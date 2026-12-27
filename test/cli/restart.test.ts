// What `portmates restart` says and calls. test/restart has it with real projects.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Context } from "../../src/commands/context.ts";
import { type Checkout, PortmatesError } from "../../src/types.ts";
import { folder, git, repository, tempFolder } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

/** shop runs in the background, as far as the registry knows, with a one-off command. */
async function setUp(t: TestContext, overrides: Partial<Context> = {}) {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  writeFileSync(join(dir, "package.json"), '{ "scripts": { "dev": "vite" } }');
  const tools = fake(dir, overrides);
  const { registry } = tools.context;
  await registry.ensure(dir);
  const start = {
    command: ["vite", "--host"],
    cwd: folder(dir, "web"),
    extras: [{ name: "dev:convex", command: ["bun", "run", "dev:convex"] }],
  };
  const run = { pid: process.pid, startedAt: Date.now(), start, background: true };
  await registry.setRun("shop", run);
  tools.running.add("shop");
  const checkout = async () => (await registry.read()).checkouts[0] as Checkout;
  return { ...tools, root, dir, registry, run, checkout };
}

test("restart stops it and starts the same again, also by its name", async (t) => {
  const { portmates, calls, context, root } = await setUp(t);
  context.cwd = root;
  const { code, out, err } = await portmates("restart", "Shop");
  assert.deepEqual([code, err], [0, ""]);
  assert.match(out, /^Restarted shop with: vite --host.*dev:convex.*, in .*\/shop\/web\n$/);
  assert.deepEqual(calls, [
    "stopProject shop for a restart",
    "ensureProxy",
    `startInBackground shop: vite --host in ${join(root, "shop", "web")} with bun run dev:convex`,
  ]);
});

test("a proxy that doesn't start is said, and the project runs", async (t) => {
  const { portmates, context } = await setUp(t);
  context.ensureProxy = () => Promise.reject(new PortmatesError("Something broke."));
  const { code, out, err } = await portmates("restart");
  assert.equal(code, 0);
  assert.match(out, /^Restarted shop/);
  assert.match(err, /The proxy didn't start.*Something broke\./s);
});

test("nothing is stopped when it couldn't be started again", async (t) => {
  const { portmates, calls, dir, checkout, run, registry, context, root } = await setUp(t);
  const goesOn = async (reason: RegExp, ...name: string[]) => {
    const { code, out, err } = await portmates("restart", ...name);
    assert.deepEqual([code, out], [1, ""]);
    assert.match(err, /^shop(-fix)? goes on as it is, because it couldn't be started again now\. /);
    assert.match(err, reason);
    assert.deepEqual(calls, []);
    assert.equal((await checkout()).restart, undefined);
  };
  // A worktree without packages of its own.
  const main = repository(root, "main");
  writeFileSync(join(main, "package.json"), '{ "dependencies": { "vite": "1" } }');
  writeFileSync(join(main, "bun.lock"), "");
  git(main, "add", ".");
  git(main, "commit", "-qm", "packages");
  const tree = join(root, "shop-fix");
  git(main, "worktree", "add", "-q", "-b", "fix", tree);
  const { name } = await registry.ensure(tree);
  await registry.setRun(name, { ...run, start: { command: ["vite"], cwd: tree } });
  context.isRunning = () => true;
  const missing = await portmates("restart", name);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /goes on as it is.*dependencies aren't installed.*bun install/s);
  assert.deepEqual(calls, []);

  context.cwd = root;
  rmSync(dir, { recursive: true });
  await goesOn(/Its folder is gone: .*shop/, "shop");
});

test("a failed stop ends the restart, and a failed start is kept as after any start", async (t) => {
  const { portmates, calls, context, checkout, registry } = await setUp(t);
  context.stopProject = () => Promise.reject(new PortmatesError("shop hasn't ended."));
  assert.deepEqual(await portmates("restart"), { code: 1, out: "", err: "shop hasn't ended.\n" });
  assert.equal((await checkout()).restart, undefined);

  context.stopProject = async () => registry.setRun("shop", null, { interrupted: true });
  context.startInBackground = () => Promise.reject(new PortmatesError("There is no such command."));
  const { code, err } = await portmates("restart");
  assert.equal(code, 1);
  assert.equal(
    err,
    "shop was stopped, but couldn't be started again:\nThere is no such command.\n",
  );
  assert.equal((await checkout()).restart?.refused, true);
  assert.equal((await checkout()).lastRun?.failed, true);
  assert.ok(calls.some((call) => /^replaceOutput shop: .*There is no such command/.test(call)));
});

test("one that doesn't run is started, and one that isn't known isn't", async (t) => {
  const { portmates, calls, registry, running, root, context } = await setUp(t);
  await registry.setRun("shop", null);
  running.delete("shop");
  const { code, out } = await portmates("restart", "shop");
  assert.equal(code, 0);
  assert.match(out, /^shop wasn't running, so it was only started, with: vite --host/);
  assert.match(out, /`portmates output shop`, and stop it with `portmates stop shop`\.\n$/);
  assert.ok(calls.some((call) => call.startsWith("startInBackground shop: vite")));

  context.cwd = folder(root, "new");
  assert.match((await portmates("restart")).err, /doesn't know how to start this project/);
  assert.match((await portmates("restart", "nope")).err, /no project called "nope"/);
  assert.equal((await portmates("restart", "shop", "--", "vite")).code, 2);
});

test("list says that it restarts, and forget waits for it", async (t) => {
  const { portmates, registry, running, checkout } = await setUp(t);
  const { run } = await checkout();
  await registry.setRestart("shop", () => ({
    ...{ id: "r1", pid: process.pid, at: Date.now(), background: true },
    start: run?.start ?? { command: ["vite"], cwd: "/" },
  }));
  await registry.setRun("shop", null);
  running.delete("shop");
  const { out } = await portmates("list", "--json");
  const [shop] = JSON.parse(out).projects;
  assert.deepEqual([shop.state, shop.restarting, shop.background], ["starting", true, true]);
  assert.equal((await portmates("forget", "shop", "--yes")).code, 1);
  assert.match((await portmates("start")).out, /^shop is restarting, so there is nothing to start/);
});
