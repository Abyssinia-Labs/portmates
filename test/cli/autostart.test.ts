import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { replaceOutput } from "../../src/background.ts";
import { FINISHED } from "../../src/login-item.ts";
import { PortmatesError } from "../../src/types.ts";
import { folder, git, repository, tempFolder } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

/** Projects that ran before, and don't now. */
async function setUp(t: TestContext, ...names: string[]) {
  const root = tempFolder(t);
  const tools = fake(root);
  const { registry } = tools.context;
  for (const name of names) {
    const cwd = folder(root, name);
    await registry.ensure(cwd);
    const start = { command: ["vite", name], cwd };
    await registry.setRun(name, { pid: process.pid, startedAt: Date.now(), start });
    await registry.setRun(name, null);
  }
  const project = async (name: string) =>
    (await registry.read()).checkouts.find((checkout) => checkout.name === name);
  const marked = async () =>
    (await registry.read()).checkouts.filter((each) => each.autostart).map(({ name }) => name);
  return { ...tools, root, registry, project, marked };
}

test("on marks a project and off undoes it; the last one takes the login item along", async (t) => {
  const { portmates, calls, context, root, marked } = await setUp(t, "blog", "shop");
  assert.match((await portmates("autostart")).out, /^No project starts when you log in\./);
  context.cwd = join(root, "shop");
  const on = await portmates("autostart", "on");
  assert.deepEqual([on.code, on.err], [0, ""]);
  assert.match(
    on.out,
    /^shop starts .* with: vite shop\n.*portmates-login.*stays on when nobody uses it\.\n$/s,
  );
  await portmates("idle", "off");
  assert.doesNotMatch((await portmates("autostart", "on", "Blog")).out, /stays on/);
  assert.deepEqual(await marked(), ["blog", "shop"]);
  assert.match((await portmates("autostart")).out, /^When you log in, blog and shop start /);

  assert.equal((await portmates("autostart", "off")).out, "shop doesn't start when you log in.\n");
  assert.deepEqual(calls, ["install login item", "install login item"]);
  await portmates("autostart", "off", "blog");
  assert.equal(calls.at(-1), "remove login item");
  assert.deepEqual(await marked(), []);
});

test("on refuses what it would have to guess, and marks nothing without a login item", async (t) => {
  const { portmates, calls, context, registry, root, marked } = await setUp(t, "shop", "gone");
  const dir = folder(root, "new");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
  context.cwd = dir;
  assert.match((await portmates("autostart", "on")).err, /doesn't know this folder's project yet/);
  await registry.ensure(dir);
  assert.match((await portmates("autostart", "on")).err, /would be a guess.*portmates start new/);
  rmSync(join(root, "gone"), { recursive: true });
  assert.match((await portmates("autostart", "on", "gone")).err, /its folder is gone/);
  assert.deepEqual(calls, []);

  context.loginItem.install = () => Promise.reject(new PortmatesError("Not writable."));
  const { code, err } = await portmates("autostart", "on", "shop");
  assert.deepEqual([code, err, await marked()], [1, "Not writable.\n", []]);
});

test("on says at once when a login wouldn't work", async (t) => {
  const { portmates, context, marked } = await setUp(t, "shop");
  context.loginItem.problems = async () => ["It is turned off."];
  context.loginItem.check = async () => "no";
  const { code, err } = await portmates("autostart", "on", "shop");
  assert.equal(code, 0);
  assert.match(err, /^It is turned off\.\nNothing would start at login: Portmates isn't found/);
  assert.deepEqual(await marked(), ["shop"]);
});

test("run starts the marked projects that don't run, and no others", async (t) => {
  const { portmates, calls, context, registry, running, root } = await setUp(
    ...([t, "blog", "shop", "wiki"] as const),
  );
  const empty = await portmates("autostart", "run");
  assert.deepEqual([empty.code, calls.splice(0)], [0, ["remove login item"]]);

  await registry.setAutostart("blog", true);
  await registry.setAutostart("shop", true);
  const extras = [{ name: "dev:convex", command: ["convex", "dev"] }];
  await registry.setSetup("shop", { extras });
  running.add("blog");
  const { code, out } = await portmates("autostart", "run");
  assert.equal(code, 0);
  assert.equal(
    out,
    "Started shop in the background with: vite shop, with dev:convex\n" +
      `blog is already running.\n${FINISHED}\n`,
  );
  assert.deepEqual(calls.splice(0).sort(), [
    "ensureProxy",
    `startInBackground shop: vite shop in ${join(root, "shop")} with convex dev`,
  ]);

  // Somebody starts it at the same moment.
  context.startInBackground = async ({ name }) => {
    running.add(name);
    throw new PortmatesError(`${name} is already running (process 1).`);
  };
  const raced = await portmates("autostart", "run");
  assert.deepEqual([raced.code, raced.err], [0, ""]);
});

test("one that can't be started is kept as failed, with the reason as its output", async (t) => {
  const { portmates, context, registry, project, root } = await setUp(t, "a", "b", "gone", "ran");
  for (const name of ["a", "b", "gone", "ran"]) await registry.setAutostart(name, true);
  rmSync(join(root, "gone"), { recursive: true });
  const noted = new Map<string, string>();
  context.replaceOutput = async (name, message) => {
    noted.set(name, message);
  };
  const { startInBackground } = context;
  context.startInBackground = async (checkout, start) => {
    if (checkout.name === "a") throw new PortmatesError("No permission.");
    if (checkout.name === "ran") {
      // It began, so what it printed is there already.
      const run = { pid: process.pid, startedAt: Date.now(), start, background: true };
      await registry.setRun("ran", run);
      await registry.setRun("ran", null, { failed: true });
      throw new PortmatesError("ran didn't start:\nvite: not found");
    }
    await startInBackground(checkout, start);
  };
  const { code, out, err } = await portmates("autostart", "run");
  assert.equal(code, 1);
  assert.ok(out.endsWith(`Started b in the background with: vite b\n${FINISHED}\n`), out);
  assert.match(err, /a: No permission\./);
  assert.deepEqual([...noted.keys()].sort(), ["a", "gone"]);
  assert.equal(noted.get("a"), "It was not started at login. No permission.");
  assert.match(noted.get("gone") ?? "", /its folder is gone/);
  const failed = async (name: string) => (await project(name))?.lastRun?.failed;
  assert.deepEqual(
    [await failed("a"), await failed("b"), await failed("gone"), await failed("ran")],
    [true, false, false, true],
  );
  assert.deepEqual((await project("a"))?.lastRun?.command, ["vite", "a"]);
  assert.equal((await project("a"))?.run, null);
});

test("a worktree without its dependencies isn't started at login either", async (t) => {
  const { portmates, context, registry, root, calls } = await setUp(t);
  const main = repository(root, "shop");
  const tree = join(main, "trees", "fix");
  git(main, "worktree", "add", "-q", "-b", "fix", tree);
  writeFileSync(join(tree, "package.json"), JSON.stringify({ dependencies: { vite: "1" } }));
  writeFileSync(join(tree, "bun.lock"), "");
  const { name } = await registry.ensure(tree);
  await registry.setSetup(name, { start: { command: ["vite"], cwd: tree }, extras: [] });
  await registry.setAutostart(name, true);
  context.cwd = root;
  const { code, err } = await portmates("autostart", "run");
  assert.equal(code, 1);
  assert.match(err, /its dependencies aren't installed.*bun install/s);
  assert.deepEqual(
    calls.map((call) => call.split(":")[0]),
    ["ensureProxy", `replaceOutput ${name}`],
  );
});

test("the message takes the place of older output", async (t) => {
  const { portmates, context } = await setUp(t, "shop");
  const { readOutput } = await import("../../src/background.ts");
  context.readOutput = readOutput;
  await replaceOutput("shop", "first");
  await replaceOutput("shop", "It was not started at login.");
  assert.equal(
    (await portmates("output", "shop")).out,
    "portmates: It was not started at login.\n",
  );
});

test("forgetting a marked project takes the login item along with the last one", async (t) => {
  const { portmates, calls, registry } = await setUp(t, "blog", "shop", "wiki");
  await registry.setAutostart("blog", true);
  await registry.setAutostart("shop", true);
  const forgotten = async (name: string) => {
    calls.length = 0;
    assert.equal((await portmates("forget", name, "--yes")).code, 0);
    return calls.includes("remove login item");
  };
  assert.equal(await forgotten("wiki"), false);
  assert.equal(await forgotten("blog"), false);
  assert.equal(await forgotten("shop"), true);
});

test("doctor reports the login item's problems, and looks where a login would", async (t) => {
  const { portmates, context, registry } = await setUp(t, "shop");
  const asked: string[][] = [];
  let problems: string[] = [];
  context.loginItem.problems = async (marked) => {
    asked.push(marked);
    return problems;
  };
  context.loginItem.check = async () => assert.fail("nothing is marked, so nothing is looked for");
  assert.equal((await portmates("doctor")).out, "No problems found.\n");
  await registry.setAutostart("shop", true);
  context.loginItem.check = async () => "no shell";
  const { code, out } = await portmates("doctor");
  assert.equal(code, 1);
  assert.match(out, /^- At login, your shell doesn't start as it does in a terminal/);
  problems = ["The login item is missing."];
  assert.equal(
    (await portmates("doctor")).out,
    "- The login item is missing.\n\n1 problem found.\n",
  );
  assert.deepEqual(asked, [[], ["shop"], ["shop"]]);
});
