import assert from "node:assert/strict";
import { test } from "node:test";
import { folder, tempFolder } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

test("idle shows when unused projects are stopped, and changes it", async (t) => {
  const { portmates, context } = fake(tempFolder(t));
  const { registry } = context;
  const shown = await portmates("idle");
  assert.deepEqual([shown.code, shown.err], [0, ""]);
  assert.match(shown.out, /^A project in the background is stopped .* for 4 hours\.\n.*idle off`/);
  assert.equal("idleHours" in (await registry.read()), false, "looking changes nothing");

  for (const [typed, hours, words] of [
    ["8", 8, "8 hours"],
    ["0.5", 0.5, "0.5 hours"],
    ["1", 1, "an hour"],
  ] as const) {
    const { code, out } = await portmates("idle", typed);
    assert.equal(code, 0);
    assert.ok(out.includes(`has used it for ${words}.\n`), out);
    assert.match(out, /projects that run now/);
    assert.equal((await registry.read()).idleHours, hours);
  }
  const off = await portmates("idle", "off");
  assert.match(off.out, /^Projects that nobody uses are left running\.\n/);
  assert.equal((await registry.read()).idleHours, 0);
  assert.match((await portmates("idle")).out, /`portmates idle 4`/);
});

test("idle refuses what isn't a number of hours", async (t) => {
  const { portmates, context } = fake(tempFolder(t));
  for (const [typed, message] of [
    ["0", /isn't a number of hours from 0\.25.*idle off/],
    ["0.1", /from 0\.25/],
    ["4h", /"4h" isn't a number/],
    ["1e3", /isn't a number/],
    ["9".repeat(400), /isn't a number/],
    ["shop", /"shop" isn't a number/],
  ] as const) {
    const { code, out, err } = await portmates("idle", typed);
    assert.deepEqual([code, out], [2, ""], typed);
    assert.match(err, message);
  }
  assert.match((await portmates("idle", "4", "shop")).err, /portmates idle keep shop/);
  assert.match((await portmates("idle", "keep", "a", "b")).err, /"b" is one too many/);
  assert.equal("idleHours" in (await context.registry.read()), false);
});

test("idle keep and allow are for one project, by name or by folder", async (t) => {
  const root = tempFolder(t);
  const { portmates, context } = fake(folder(root, "shop"));
  const { registry } = context;
  const kept = async () =>
    (await registry.read()).checkouts.filter(({ keepOn }) => keepOn).map(({ name }) => name);
  const unknown = await portmates("idle", "keep");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /doesn't know this folder's project yet.*portmates start/);
  assert.equal((await portmates("idle", "keep", "nope")).code, 1);
  assert.deepEqual((await registry.read()).checkouts, []);

  await registry.ensure(context.cwd);
  await registry.ensure(folder(root, "blog"));
  assert.equal(
    (await portmates("idle", "keep")).out,
    "shop is never stopped for not being used.\n",
  );
  await portmates("idle", "keep", "Blog");
  assert.deepEqual(await kept(), ["shop", "blog"]);
  assert.match((await portmates("idle")).out, /\nNever stopped for that: blog and shop\.\n/);

  assert.match((await portmates("idle", "allow")).out, /^shop is stopped when .* 4 hours\.\n$/);
  await registry.setAutostart("shop", true);
  assert.match((await portmates("idle")).out, /\nNever stopped for that: blog and shop\.\n/);
  assert.match((await portmates("idle", "allow")).out, /^shop still stays on.*autostart off shop/);
  await registry.setAutostart("shop", false);
  await portmates("idle", "off");
  assert.match((await portmates("idle", "allow", "blog")).out, /^blog .*`portmates idle 4`/);
  assert.deepEqual(await kept(), []);
});
