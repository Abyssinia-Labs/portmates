// What the registry keeps of a restart, and when that is over.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { registryFile } from "../../src/paths.ts";
import { openRegistry } from "../../src/registry.ts";
import {
  beginRestart,
  cancelRestart,
  endRestart,
  failedRestart,
  isBetween,
  RESTART_MS,
  restartingSince,
} from "../../src/restart.ts";
import type { Checkout, Restart, StartCommand } from "../../src/types.ts";
import { folder, tempFolder } from "../registry/helpers.ts";

/** The project shop, which this test pretends to run. */
async function setUp(t: TestContext) {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  const start: StartCommand = {
    command: ["vite", "it's"],
    cwd: dir,
    extras: [{ name: "dev:convex", command: ["bun", "run", "dev:convex"] }],
  };
  const checkout = async () => (await registry.read()).checkouts[0] as Checkout;
  const run = (more: Partial<Checkout["run"]> = {}) =>
    registry.setRun("shop", {
      ...{ pid: process.pid, startedAt: Date.now(), start, background: true },
      ...more,
    });
  /** Its old run has ended for the restart. */
  const between = async (): Promise<Restart> => {
    await run();
    const restart = await beginRestart(registry, "shop");
    assert.ok(restart);
    await registry.setRun("shop", null, { interrupted: true });
    return restart;
  };
  const edit = (change: (restart: Restart) => void) => {
    const state = JSON.parse(readFileSync(registryFile(), "utf8"));
    change(state.checkouts[0].restart);
    writeFileSync(registryFile(), JSON.stringify(state));
  };
  return { registry, start, checkout, run, between, edit };
}

/** The pid of a process that has ended. */
async function endedPid(): Promise<number> {
  const child = spawn("/usr/bin/true");
  await once(child, "exit");
  return child.pid as number;
}

test("a restart repeats what the run used, and is over once the new run has ended", async (t) => {
  const { registry, start, checkout, run, between } = await setUp(t);
  const restart = await between();
  assert.deepEqual(restart.start, start);
  assert.equal(restartingSince(await checkout()), restart.at);
  assert.ok(isBetween(await checkout()));

  await run({ restart: restart.id });
  assert.equal(isBetween(await checkout()), false, "the new run is there");
  assert.equal(restartingSince(await checkout()), restart.at, "until it answers, for a while");
  await registry.setRun("shop", null);
  assert.equal(restartingSince(await checkout()), null);
});

test("only one can restart a project at a time", async (t) => {
  const { registry, checkout, run } = await setUp(t);
  await run();
  const all = await Promise.allSettled([1, 2, 3].map(() => beginRestart(registry, "shop")));
  const began = all.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  assert.equal(began.length, 1);
  for (const one of all) {
    if (one.status === "rejected") assert.match(one.reason.message, /^shop is restarting already/);
  }
  assert.equal((await checkout()).restart?.id, began[0]?.id);

  // Once it is over, another one can begin.
  await endRestart(registry, "shop", began[0] as Restart);
  assert.ok(await beginRestart(registry, "shop"));
});

test("what can't restart is left as it is", async (t) => {
  const { registry, checkout, run } = await setUp(t);
  assert.equal(await beginRestart(registry, "shop"), null, "it doesn't run");

  await run({ background: false });
  await assert.rejects(beginRestart(registry, "shop"), (error: Error) => {
    assert.match(error.message, /older version of Portmates.*Nothing was changed\. Press Ctrl-C/s);
    assert.match(error.message, /portmates stop shop, and then portmates start shop$/);
    return true;
  });
  await run({ background: false, canRestart: true });
  assert.equal((await beginRestart(registry, "shop"))?.background, false);

  await run();
  await registry.noteStop("shop", process.pid, "one");
  await assert.rejects(beginRestart(registry, "shop"), /being stopped right now/);
  assert.equal((await checkout()).restart, undefined);
});

test("one that is only just starting is restarted once it says with what", async (t) => {
  const { registry, start, run } = await setUp(t);
  const startedAt = Date.now();
  await registry.setRun("shop", { pid: process.pid, startedAt });
  const restarting = beginRestart(registry, "shop");
  await run({ startedAt });
  assert.deepEqual((await restarting)?.start, start);
});

test("a stop in between wins, and only `stop --all` is resumed", async (t) => {
  const { registry, checkout, run, between } = await setUp(t);
  for (const how of ["one", "all"] as const) {
    const { id } = await between();
    assert.equal((await checkout()).lastRun?.resume, true, "were it cut off now");
    assert.ok(await cancelRestart(registry, "shop", how));
    assert.equal(restartingSince(await checkout()), null);
    assert.equal((await checkout()).lastRun?.resume, how === "all" ? true : undefined);
    await assert.rejects(run({ restart: id }), /was stopped while it was restarting/);
    assert.equal((await checkout()).run, null);
  }
  assert.equal(await cancelRestart(registry, "shop", "one"), null, "nothing to cancel");
});

test("a stop counts at once, also when the old run ends right then", async (t) => {
  const { registry, checkout, run } = await setUp(t);
  for (const how of ["one", "all"] as const) {
    await run();
    await beginRestart(registry, "shop");
    assert.ok(await cancelRestart(registry, "shop", how));
    await registry.setRun("shop", null, { interrupted: true });
    assert.equal((await checkout()).lastRun?.resume, how === "all" ? true : undefined, how);
  }
});

test("a start in between wins too", async (t) => {
  const { checkout, run, between } = await setUp(t);
  const { id } = await between();
  await run();
  assert.equal((await checkout()).restart, undefined);
  await assert.rejects(run({ restart: id, startedAt: Date.now() + 1 }), /was stopped while/);
  assert.notEqual((await checkout()).run, null);
});

test("one that was cut off is over, and the project can start and be forgotten", async (t) => {
  const { registry, checkout, run, between, edit } = await setUp(t);
  await between();
  await assert.rejects(registry.remove("shop"), /shop is running/);
  const pid = await endedPid();
  edit((restart) => {
    restart.pid = pid;
  });
  assert.equal(restartingSince(await checkout()), null);
  assert.equal((await checkout()).lastRun?.resume, true, "`portmates resume` offers it");
  assert.equal(failedRestart(await checkout()), null);
  await run();
  await registry.setRun("shop", null);
  await registry.remove("shop");
});

test("one that takes too long isn't shown for ever, whatever it still does", async (t) => {
  const { checkout, between, edit } = await setUp(t);
  await between();
  edit((restart) => {
    restart.at -= RESTART_MS;
  });
  assert.equal(restartingSince(await checkout()), null);
});

test("one that didn't come back failed, unless somebody stopped it", async (t) => {
  const { registry, checkout, run, between } = await setUp(t);
  const end = async (stop?: "one" | "all" | "idle") => {
    const restart = await between();
    await run({ restart: restart.id });
    if (stop) await registry.noteStop("shop", process.pid, stop);
    await registry.setRun("shop", null, { failed: true });
    return failedRestart(await checkout());
  };
  assert.ok(await end());
  for (const stop of ["one", "all", "idle"] as const) assert.equal(await end(stop), null, stop);

  const restart = await between();
  await registry.setRestart("shop", () => ({ ...restart, refused: true }));
  assert.ok(failedRestart(await checkout()));
  assert.equal(restartingSince(await checkout()), null);
});

test("what was chosen for the project stays, and nonsense is dropped", async (t) => {
  const { registry, checkout, run, between, edit } = await setUp(t);
  await registry.setKeepOn("shop", true);
  await registry.setAutostart("shop", true);
  await registry.setDefault("shop");
  const before = await registry.read();
  const { id } = await between();
  await run({ restart: id });
  const { checkouts, ...rest } = await registry.read();
  const { run: _, restart: __, lastRun: ___, ...kept } = checkouts[0] as Checkout;
  const { checkouts: old, ...restBefore } = before;
  const { run: ____, ...was } = old[0] as Checkout;
  assert.deepEqual([kept, rest], [was, restBefore]);

  edit((restart) => {
    restart.pid = -1;
  });
  assert.equal((await checkout()).restart, undefined);
  assert.equal((await checkout()).name, "shop");
});
