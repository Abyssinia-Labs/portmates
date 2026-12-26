import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Context } from "../../src/commands/context.ts";
import { registryFile } from "../../src/paths.ts";
import { type Checkout, PortmatesError, type RegistryState } from "../../src/types.ts";
import { commit, repositories } from "../finished/helpers.ts";
import { folder, git } from "../registry/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

const DAY = 24 * 3600_000;

/** Has every project last run this many days ago, or never when that is null. */
function lastRan(days: number | null): void {
  const state = JSON.parse(readFileSync(registryFile(), "utf8")) as RegistryState;
  for (const checkout of state.checkouts) {
    checkout.registeredAt = Date.now() - 5 * DAY;
    delete checkout.lastRun;
    if (days === null) continue;
    const startedAt = Date.now() - days * DAY - 1000;
    checkout.lastRun = {
      command: ["vite"],
      cwd: checkout.dir,
      startedAt,
      endedAt: startedAt + 1000,
      background: true,
      failed: false,
    };
  }
  writeFileSync(registryFile(), JSON.stringify(state));
}

/** shop, with one worktree that isn't finished, `open`, and three that are. */
async function setUp(t: TestContext) {
  const place = repositories(t);
  const { root, shop, worktree } = place;
  const tools = fake(root, proxyOn3000);
  const { registry } = tools.context;
  await registry.ensure(shop);
  const dirs = new Map<string, string>();
  for (const name of ["open", "a", "b", "c"]) {
    const dir = worktree(name);
    dirs.set(name, dir);
    await registry.ensure(dir);
  }
  commit(dirs.get("open") ?? "", "new.txt", "new\n");
  lastRan(3);
  const names = async () => (await registry.read()).checkouts.map(({ name }) => name);
  return { ...place, ...tools, names, dir: (name: string) => dirs.get(name) ?? assert.fail() };
}

const branches = (dir: string) => readFileSync(join(dir, ".git", "packed-refs"), "utf8");

test("forget --finished lists them and why, and asks once", async (t) => {
  const { portmates, context, calls, names, dir, shop } = await setUp(t);
  assert.match(
    (await portmates("forget", "--finished")).err,
    /these 3 worktrees has to be confirmed.*Add --yes/s,
  );
  context.confirm = async (question) => {
    assert.equal(question, "Forget these 3 worktrees?");
    return false;
  };
  const { code, out } = await portmates("forget", "--finished");
  assert.equal(code, 1);
  assert.ok(
    out.startsWith(
      `These worktrees are finished:\n  shop-a  ${dir("a")}\n` +
        "    Its work is in main, nothing in it is unsaved, and it last ran 3 days ago.\n",
    ),
    out,
  );
  assert.match(out, /Their folders and branches stay as they are\.\nNothing was changed\.\n$/);
  assert.doesNotMatch(out, /shop-open/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await names(), ["shop", "shop-open", "shop-a", "shop-b", "shop-c"]);
  assert.ok(existsSync(shop));
});

test("forget --finished --yes takes only what Portmates keeps", async (t) => {
  const { portmates, calls, names, dir, shop } = await setUp(t);
  git(shop, "pack-refs", "--all");
  const before = branches(shop);
  const { code, out, err } = await portmates("forget", "--finished", "--yes");
  assert.deepEqual([code, err], [0, ""]);
  assert.equal(out, "Forgot shop-a.\nForgot shop-b.\nForgot shop-c.\n");
  assert.deepEqual(
    calls,
    ["a", "b", "c"].flatMap((name) => [`removeProfile shop-${name}`, `removeOutput shop-${name}`]),
  );
  assert.deepEqual(await names(), ["shop", "shop-open"]);
  for (const name of ["a", "b", "c"]) assert.ok(existsSync(join(dir(name), "list.txt")));
  assert.equal(branches(shop), before);
  const again = await portmates("forget", "--finished", "--yes");
  assert.equal(again.code, 0);
  assert.match(again.out, /^No worktree is finished, so there is nothing to forget\./);
});

test("one that changed while it asked is kept, and it says so", async (t) => {
  const { portmates, context, running, names, dir } = await setUp(t);
  context.confirm = async () => {
    writeFileSync(join(dir("a"), "unsaved.txt"), "x");
    running.add("shop-b");
    return true;
  };
  const { code, out } = await portmates("forget", "--finished");
  assert.equal(code, 0);
  assert.match(
    out,
    /\nshop-a was kept, because it changed.*\nshop-b was kept, because it was started.*\nForgot shop-c\.\n$/,
  );
  assert.deepEqual(await names(), ["shop", "shop-open", "shop-a", "shop-b"]);
});

test("one that never ran counts from when it was added", async (t) => {
  const { portmates, context } = await setUp(t);
  context.confirm = async () => false;
  lastRan(null);
  assert.match((await portmates("forget", "--finished")).out, /unsaved, and it never ran\./);
  lastRan(1);
  assert.match((await portmates("forget", "--finished")).out, /^No worktree is finished/);
});

test("list --json says which are finished", async (t) => {
  const { portmates, running, root, context, shop } = await setUp(t);
  await context.registry.ensure(folder(root, "plain"));
  running.add("shop-c");
  // Those that run have a run in the registry too.
  await context.registry.setRun("shop-c", { pid: process.pid, startedAt: Date.now() });
  const { out } = await portmates("list", "--json");
  const { projects } = JSON.parse(out) as { projects: { name: string; finished: unknown }[] };
  assert.deepEqual(Object.fromEntries(projects.map(({ name, finished }) => [name, finished])), {
    shop: null,
    "shop-open": false,
    "shop-a": true,
    "shop-b": true,
    "shop-c": false,
    plain: null,
  });
  assert.ok(existsSync(shop));
});

test("the dashboard learns of them, and checks each again before it forgets it", async (t) => {
  const { portmates, context, names, dir } = await setUp(t);
  Object.assign(context, { terminal: { input: process.stdin, output: process.stdout } });
  const all = async (registry: Context["registry"]) => (await registry.read()).checkouts;
  let problem = "";
  context.runDashboard = async ({ readStatus, clear }) => {
    assert.deepEqual((await readStatus()).finished, new Map(), "the first screen doesn't wait");
    const deadline = Date.now() + 20_000;
    let finished = (await readStatus()).finished;
    while (!finished?.size && Date.now() < deadline) {
      await new Promise(setImmediate);
      finished = (await readStatus()).finished;
    }
    assert.deepEqual([...(finished ?? [])].map(([name]) => name).sort(), [
      "shop-a",
      "shop-b",
      "shop-c",
    ]);
    const chosen = (await all(context.registry)).filter(({ name }) => finished?.has(name));
    writeFileSync(join(dir("b"), "unsaved.txt"), "x");
    await clear(chosen, chosen).catch((error: Error) => {
      assert.ok(error instanceof PortmatesError);
      problem = error.message;
    });
    assert.deepEqual((await readStatus()).finished, new Map(), "b isn't offered again");
    return 0;
  };
  assert.equal((await portmates()).code, 0);
  assert.match(problem, /^2 of 3 .* forgotten\.\nshop-b was kept, because it changed/);
  assert.deepEqual(await names(), ["shop", "shop-open", "shop-b"] satisfies Checkout["name"][]);
});
