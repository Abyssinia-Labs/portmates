import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import { home, registryFile } from "../../src/paths.ts";
import { isRunning, openRegistry, wantsResume, wasIdle } from "../../src/registry.ts";
import type {
  Checkout,
  Ending,
  ExtraRun,
  PortMapping,
  RegistryState,
  StopReason,
} from "../../src/types.ts";
import { privateRangePort } from "../runner/helpers.ts";
import { config, folder, git, repository, tempFolder } from "./helpers.ts";

const script = (name: string) => join(import.meta.dirname, name);
const mode = (path: string) => statSync(path).mode & 0o777;
const now = () => ({ pid: process.pid, startedAt: Date.now() });

/** Kills a process the test started, and waits until it is gone. */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

test("a missing registry is empty, and reading creates nothing", async (t) => {
  tempFolder(t);
  const state = await openRegistry().read();
  assert.deepEqual(state, { version: 1, checkouts: [], defaultName: null });
  assert.equal(existsSync(home()), false);
});

test("ensure registers once and keeps name and port", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  const first = await registry.ensure(dir);
  assert.equal(first.name, "shop");
  assert.equal(first.run, null);
  const [web] = first.ports;
  assert.ok(web && web.privatePort >= 42000 && web.privatePort <= 42999);
  assert.deepEqual({ ...web, privatePort: 0 }, { app: "web", publicPort: 3000, privatePort: 0 });
  assert.deepEqual(await registry.ensure(dir), first);
  assert.deepEqual((await registry.read()).checkouts, [first]);
});

test("files are private, even in a folder that was open to others", async (t) => {
  const root = tempFolder(t);
  mkdirSync(home());
  chmodSync(home(), 0o755);
  await openRegistry().ensure(folder(root, "shop"));
  assert.equal(mode(home()), 0o700);
  assert.equal(mode(registryFile()), 0o600);
  assert.equal(mode(`${registryFile()}.lock`), 0o600);
  assert.equal(existsSync(`${registryFile()}.tmp`), false);
});

test("a taken name gets a number, and portmates is always taken", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  const names: string[] = [];
  for (const parent of ["a", "b", "c"]) {
    names.push((await registry.ensure(folder(root, parent, "shop"))).name);
  }
  names.push((await registry.ensure(folder(root, "Portmates"))).name);
  assert.deepEqual(names, ["shop", "shop-2", "shop-3", "portmates-2"]);
});

test("each worktree has its own record and ports", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "bakery");
  const tree = join(root, "fix-ui");
  git(main, "worktree", "add", "-q", tree);
  const registry = openRegistry();
  const one = await registry.ensure(main);
  const two = await registry.ensure(folder(tree, "src"));
  assert.deepEqual([one.name, two.name], ["bakery", "bakery-fix-ui"]);
  assert.notEqual(one.ports[0]?.privatePort, two.ports[0]?.privatePort);
});

test("a private port in use is not given out", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  // Another project has all ports below this test's own one, so that is the next to give out.
  const port = await privateRangePort();
  const ports = Array.from({ length: port - 42000 }, (_, i) => ({
    ...{ app: `app${i}`, publicPort: 10_000 + i, privatePort: 42000 + i },
  }));
  const checkouts = [{ name: "blog", dir: "/blog", ports, run: null }];
  mkdirSync(home(), { mode: 0o700 });
  writeFileSync(registryFile(), JSON.stringify({ version: 1, checkouts, defaultName: null }));
  const given = async () => (await registry.ensure(dir)).ports[0]?.privatePort;
  assert.equal(await given(), port);

  await registry.remove("shop");
  const server = createServer().listen(port, "::1");
  await once(server, "listening");
  t.after(() => server.close());
  assert.ok(((await given()) ?? 0) > port);
});

test("config changes keep the private ports already given out", async (t) => {
  const dir = folder(tempFolder(t), "salon");
  const registry = openRegistry();
  const ports = async () =>
    Object.fromEntries((await registry.ensure(dir)).ports.map((m) => [m.app, m.privatePort]));

  const { web } = await ports();
  config(dir, { apps: { admin: { port: 3001 }, web: { port: 3000 } } });
  const both = await ports();
  assert.equal(both.web, web);
  assert.notEqual(both.admin, web);
  assert.deepEqual(Object.keys(both), ["admin", "web"], "the config's order decides the main app");

  config(dir, { apps: { site: { port: 3000 }, admin: { port: 3005 } } });
  assert.deepEqual(await ports(), { site: web, admin: both.admin }, "renamed and moved apps");

  config(dir, { apps: { site: { port: 3005 }, admin: { port: 3000 } } });
  assert.deepEqual(await ports(), { site: both.admin, admin: web }, "the public port decides");
});

test("a running project keeps its ports until its next run", async (t) => {
  const dir = folder(tempFolder(t), "salon");
  const registry = openRegistry();
  const before = await registry.ensure(dir);
  await registry.setRun("salon", now());
  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  assert.deepEqual((await registry.ensure(dir)).ports, before.ports);
  await registry.setRun("salon", null);
  assert.equal((await registry.ensure(dir)).ports.length, 2);
});

test("a broken config stops ensure and leaves the registry alone", async (t) => {
  const dir = folder(tempFolder(t), "salon");
  const registry = openRegistry();
  await registry.ensure(dir);
  const before = readFileSync(registryFile(), "utf8");
  config(dir, { apps: {} });
  await assert.rejects(registry.ensure(dir), /at least one app/);
  assert.equal(readFileSync(registryFile(), "utf8"), before);
});

/** What `portmates use` chose, as "port name", and the one name that older versions go by. */
async function chosen(): Promise<[string[], string | null]> {
  const { plainLocalhost = [], defaultName } = await openRegistry().read();
  return [plainLocalhost.map(({ port, name }) => `${port} ${name}`), defaultName];
}

/** Registers a project with these ports, or gives it these. */
async function withPorts(root: string, name: string, ...ports: number[]): Promise<void> {
  const dir = join(root, name);
  if (!existsSync(dir)) folder(root, name);
  config(dir, { apps: Object.fromEntries(ports.map((port) => [`app-${port}`, { port }])) });
  await openRegistry().ensure(dir);
}

test("each port has its own project at plain localhost", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  await withPorts(root, "canvas", 4519);
  await withPorts(root, "shop", 3000);
  await withPorts(root, "salon", 3000, 3001);
  await registry.setDefault("canvas");
  await registry.setDefault("salon");
  assert.deepEqual(await chosen(), [["4519 canvas", "3000 salon", "3001 salon"], "salon"]);
  await registry.setDefault("shop");
  assert.deepEqual(await chosen(), [["4519 canvas", "3001 salon", "3000 shop"], "shop"]);
  await registry.setDefault(null, [3000]);
  assert.deepEqual(await chosen(), [["4519 canvas", "3001 salon"], "salon"]);

  await withPorts(root, "salon", 3000, 3005);
  assert.deepEqual(await chosen(), [["4519 canvas"], "canvas"], "salon has no 3001 any more");
  await registry.remove("canvas");
  assert.deepEqual(await chosen(), [[], null]);
  const written = JSON.parse(readFileSync(registryFile(), "utf8"));
  assert.equal("plainLocalhost" in written, false, "nothing is left in the file");
});

test("a choice made or ended by Portmates 0.2.0 counts, and leaves other ports alone", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  await withPorts(root, "canvas", 4519);
  await withPorts(root, "shop", 3000);
  await withPorts(root, "salon", 3000, 3001);
  /** It changes what it knows, and writes the rest as it was. */
  const older = (change: (state: RegistryState) => void) => {
    const state = JSON.parse(readFileSync(registryFile(), "utf8"));
    change(state);
    writeFileSync(registryFile(), JSON.stringify(state));
  };
  const use = (name: string | null) =>
    older((state) => {
      state.defaultName = name;
    });

  use("salon");
  const [both] = await chosen();
  assert.deepEqual(both, ["3000 salon", "3001 salon"], "from before there was a list");
  await registry.setDefault("canvas");
  assert.deepEqual(await chosen(), [["3000 salon", "3001 salon", "4519 canvas"], "canvas"]);

  use("shop");
  assert.deepEqual(await chosen(), [["3001 salon", "4519 canvas", "3000 shop"], "shop"]);
  use(null);
  assert.deepEqual(await chosen(), [["3000 salon", "3001 salon"], "salon"]);
  await registry.setDefault("shop");
  assert.deepEqual(await chosen(), [["3001 salon", "3000 shop"], "shop"], "written as one again");

  older((state) => {
    state.checkouts = state.checkouts.filter(({ name }) => name !== "shop");
    state.defaultName = null;
  });
  assert.deepEqual(await chosen(), [["3001 salon"], "salon"], "forgotten there");
});

test("choices that make no sense are left out", async (t) => {
  const root = tempFolder(t);
  await withPorts(root, "shop", 3000);
  const good = JSON.parse(readFileSync(registryFile(), "utf8"));
  const own = { port: 3000, name: "shop" };
  for (const [plainLocalhost, defaultName, expected] of [
    ["shop", null, []],
    [{ 3000: "shop" }, "shop", ["3000 shop"]],
    [[null, 3000, { port: "3000", name: "shop" }, { port: 3000 }, own], "shop", ["3000 shop"]],
    [[{ port: 3000, name: "gone" }, own, own], "shop", ["3000 shop"]],
    [[{ port: 3005, name: "shop" }], "shop", []],
    [[], "gone", []],
  ] as const) {
    writeFileSync(registryFile(), JSON.stringify({ ...good, plainLocalhost, defaultName }));
    assert.deepEqual((await chosen())[0], expected, JSON.stringify(plainLocalhost));
  }
});

test("the choices are cleared, and forgotten with their project", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  await registry.ensure(folder(root, "shop"));
  await registry.setDefault("shop");
  await registry.setDefault(null);
  assert.deepEqual(await chosen(), [[], null]);
  await registry.setDefault("shop");
  await registry.remove("shop");
  assert.deepEqual(await registry.read(), { version: 1, checkouts: [], defaultName: null });
  for (const change of [
    () => registry.setDefault("shop"),
    () => registry.remove("shop"),
    () => registry.setRun("shop", null),
  ]) {
    await assert.rejects(change, /There is no project called "shop"/);
  }
});

test("a live run can't be replaced or removed, a dead one can", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  await registry.ensure(folder(root, "shop"));
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  t.after(() => stop(other));
  await once(other, "spawn");
  await registry.setRun("shop", { pid: other.pid as number, startedAt: Date.now() });

  await assert.rejects(registry.setRun("shop", now()), /already running \(process \d+\)/);
  await assert.rejects(registry.remove("shop"), /shop is running/);
  await stop(other);
  await registry.setRun("shop", now());
  assert.equal((await registry.read()).checkouts[0]?.run?.pid, process.pid);
});

test("a damaged registry is explained and never overwritten", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  const good = JSON.parse(readFileSync(registryFile(), "utf8"));
  const withCheckout = (change: object) =>
    JSON.stringify({ ...good, checkouts: [{ ...good.checkouts[0], ...change }] });
  const cases: [string, RegExp][] = [
    ["", /isn't valid JSON/],
    ['{"version": 1, "check', /isn't valid JSON/],
    ["null", /doesn't have the expected contents/],
    [withCheckout({ name: "../.." }), /doesn't have the expected contents/],
    [withCheckout({ ports: [] }), /doesn't have the expected contents/],
    [withCheckout({ run: { pid: 0, startedAt: 1 } }), /doesn't have the expected contents/],
    ['{"version": 2}', /newer version of Portmates/],
  ];
  for (const [text, message] of cases) {
    writeFileSync(registryFile(), text);
    for (const attempt of [
      () => registry.read(),
      () => registry.ensure(dir),
      () => registry.setDefault(null),
      () => registry.remove("shop"),
    ]) {
      await assert.rejects(attempt, (error: Error) => {
        assert.equal(error.name, "PortmatesError");
        assert.match(error.message, message);
        assert.ok(error.message.includes(registryFile()));
        return true;
      });
    }
    assert.equal(readFileSync(registryFile(), "utf8"), text);
  }
});

test("several processes can write at once without losing anything", async (t) => {
  const root = tempFolder(t);
  const shared = folder(root, "shared");
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => {
      // Every "app" folder wants the same name, and all writers register `shared`.
      const own = Array.from({ length: 5 }, (_, j) => folder(root, `${i}-${j}`, "app"));
      return promisify(execFile)(process.execPath, [script("writer.ts"), shared, ...own]);
    }),
  );
  const { checkouts } = await openRegistry().read();
  const distinct = (pick: (checkout: Checkout) => unknown) => new Set(checkouts.map(pick)).size;
  assert.equal(checkouts.length, 41);
  assert.equal(
    distinct((c) => c.dir),
    41,
  );
  assert.equal(
    distinct((c) => c.name),
    41,
  );
  assert.equal(
    distinct((c) => c.ports[0]?.privatePort),
    41,
  );
  assert.ok(checkouts.every((checkout) => checkout.run === null));
});

async function holdLock(t: TestContext): Promise<ChildProcess> {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const holder = spawn(process.execPath, [script("lock-holder.ts")]);
  t.after(() => stop(holder));
  await once(holder.stdout, "data");
  return holder;
}

test("a change waits for the lock, and gets it when the holder is killed", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const holder = await holdLock(t);
  writeFileSync(`${registryFile()}.tmp`, "left behind by the killed writer");

  let finished = false;
  const change = openRegistry()
    .ensure(dir)
    .then(() => {
      finished = true;
    });
  // Reading needs no lock, and an unlocked change would finish long before this many reads.
  for (let i = 0; i < 500; i++) {
    assert.deepEqual((await openRegistry().read()).checkouts, []);
    await setImmediate();
  }
  assert.equal(finished, false);
  await stop(holder);
  await change;
  assert.equal((await openRegistry().read()).checkouts[0]?.name, "shop");
});

test("a run with a command is remembered, and only its own failure marks it", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  const start = { command: ["vite", "--port", "{3000}"], cwd: dir };
  const lastRun = async () => (await registry.read()).checkouts[0]?.lastRun;
  const startedAt = Date.now();
  const run = { pid: process.pid, startedAt };

  await registry.setRun("shop", run);
  assert.equal(await lastRun(), undefined, "it hasn't got to its command yet");
  await registry.setRun("shop", { ...run, start, background: true });
  const good = { ...start, startedAt, background: true, failed: false };
  assert.deepEqual(await lastRun(), good);
  await registry.setRun("shop", null);
  const { endedAt = 0, ...rest } = (await lastRun()) ?? {};
  assert.deepEqual(rest, good);
  assert.ok(endedAt >= startedAt && endedAt <= Date.now(), "when it ended is kept");

  // A later one that ends before its command could start.
  await registry.setRun("shop", { pid: process.pid, startedAt: startedAt + 1, background: true });
  await registry.setRun("shop", null, { failed: true });
  assert.deepEqual(await lastRun(), { ...good, endedAt });

  await registry.setRun("shop", { ...run, start, background: true });
  await registry.setRun("shop", null, { failed: true });
  assert.equal((await lastRun())?.failed, true);

  await registry.setRun("shop", { ...run, start });
  assert.deepEqual(await lastRun(), { ...good, background: false });
  await registry.setRun("shop", null, { failed: true });
  assert.equal((await lastRun())?.failed, false, "a terminal shows its own failures");
});

/** A project that has run, and what is kept of its last run. */
async function withRuns(t: TestContext) {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  const extras = [{ name: "dev:convex", command: ["bun", "run", "dev:convex"] }];
  const start = { command: ["vite"], cwd: dir, extras };
  const shop = async () => (await registry.read()).checkouts[0] as Checkout;
  let startedAt = Date.now();
  /** Records a run that got to its command, and gives its pid. */
  const run = async () => {
    const run = { pid: process.pid, startedAt: ++startedAt, background: true };
    await registry.setRun("shop", { ...run, start });
    return process.pid;
  };
  return { dir, registry, start, shop, run };
}

test("a run is resumed when everything was stopped, or something else ended it", async (t) => {
  const { registry, run, shop } = await withRuns(t);
  const cases: [StopReason | null, Ending | undefined, boolean][] = [
    [null, undefined, false],
    [null, { interrupted: true }, true],
    ["one", undefined, false],
    ["one", { interrupted: true }, false],
    ["all", undefined, true],
    ["all", { interrupted: true }, true],
    ["all", { failed: true }, false],
    [null, { failed: true, interrupted: true }, false],
    ["idle", undefined, false],
    ["idle", { interrupted: true }, false],
    ["idle", { failed: true }, false],
  ];
  for (const [stop, ending, resumed] of cases) {
    const pid = await run();
    const started = (await shop()).lastRun;
    assert.deepEqual([started?.resume, started?.idle], [undefined, undefined], "a new start");
    if (stop) await registry.noteStop("shop", pid, stop);
    await registry.setRun("shop", null, ending);
    const label = JSON.stringify([stop, ending]);
    assert.equal(wantsResume(await shop()), resumed, label);
    const { lastRun } = await shop();
    assert.equal(lastRun?.resume, resumed ? true : undefined, label);
    const idle = stop === "idle";
    assert.deepEqual([lastRun?.idle, wasIdle(await shop())], [idle || undefined, idle], label);
    // Only a run in the background can fail, or be idle.
    assert.equal(lastRun?.failed, ending?.failed === true && !idle, label);
  }
});

test("a run whose process is gone counts as interrupted, also after a failed start", async (t) => {
  const { registry, start, shop } = await withRuns(t);
  const cutOff = async (how?: StopReason) => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    t.after(() => stop(child));
    await once(child, "spawn");
    const pid = child.pid as number;
    await registry.setRun("shop", { pid, startedAt: Date.now(), start });
    if (how) await registry.noteStop("shop", pid, how);
    await stop(child);
  };
  await cutOff("one");
  assert.equal(wantsResume(await shop()), false);
  await cutOff("idle");
  assert.deepEqual([wantsResume(await shop()), wasIdle(await shop())], [false, true]);
  await cutOff("all");
  assert.deepEqual([wantsResume(await shop()), wasIdle(await shop())], [true, false]);
  assert.equal((await shop()).lastRun?.idle, undefined, "settled by the next start");
  await cutOff();
  assert.equal(wantsResume(await shop()), true);

  // The next one ends before its command starts, so the one before is still what to resume.
  await registry.setRun("shop", now());
  await registry.setRun("shop", null, { failed: true });
  const { lastRun } = await shop();
  assert.deepEqual([lastRun?.resume, lastRun?.command], [true, ["vite"]]);
});

test("a stop is noted for that run only, and stopping one alone sticks", async (t) => {
  const { registry, start, shop } = await withRuns(t);
  const run = now();
  await registry.setRun("shop", run);
  await registry.noteStop("shop", run.pid + 1, "all");
  assert.equal((await shop()).run?.stop, undefined);
  for (const [stop, noted] of [
    ["idle", "idle"],
    ["all", "all"],
    ["idle", "all"],
    ["one", "one"],
    ["all", "one"],
    ["idle", "one"],
  ] as const) {
    await registry.noteStop("shop", run.pid, stop);
    assert.equal((await shop()).run?.stop, noted, stop);
  }
  await registry.setRun("shop", { ...run, start });
  assert.equal((await shop()).run?.stop, "one", "noted before its command had started");
  await registry.setRun("shop", { ...now(), startedAt: run.startedAt + 1, start });
  assert.equal((await shop()).run?.stop, undefined, "a new run");
});

test("what is noted about a run belongs to that run", async (t) => {
  const { registry, start, shop } = await withRuns(t);
  const run = now();
  await registry.setRun("shop", run);
  await registry.noteRun("shop", run.pid + 1, { usedAt: 5, elsewhere: [5173] });
  assert.deepEqual((await shop()).run, run);
  await registry.noteRun("shop", run.pid, { usedAt: 5 });
  // Neither a port of Portmates' own nor one below 1024 can be in portmates.json.
  await registry.noteRun("shop", run.pid, { elsewhere: [8787, 5173, 8787, 42001, 80] });
  await registry.noteRun("shop", run.pid, { usedAt: Number.NaN });
  const noted = { usedAt: 5, elsewhere: [8787, 5173] };
  assert.deepEqual((await shop()).run, { ...run, ...noted });

  await registry.setRun("shop", { ...run, start });
  assert.deepEqual((await shop()).run, { ...run, ...noted, start }, "noted before its command");
  await registry.noteRun("shop", run.pid, { elsewhere: [] });
  assert.deepEqual((await shop()).run, { ...run, usedAt: 5, elsewhere: [], start });

  const next = { ...run, startedAt: run.startedAt + 1, start };
  await registry.setRun("shop", next);
  assert.deepEqual((await shop()).run, next, "a new run starts without them");
  await registry.setRun("shop", null);
  await registry.noteRun("shop", run.pid, { usedAt: 6 });
  assert.equal((await shop()).run, null);
});

test("when unused projects are stopped is kept, for all and for one", async (t) => {
  const { registry, shop } = await withRuns(t);
  const hours = async () => (await registry.read()).idleHours;
  assert.equal(await hours(), undefined);
  for (const value of [0.5, 0, 12]) {
    await registry.setIdleHours(value);
    assert.equal(await hours(), value);
  }
  for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(registry.setIdleHours(value), /number of hours.*Nothing was changed/);
  }
  assert.equal(await hours(), 12);
  await registry.setIdleHours(null);
  assert.equal("idleHours" in (await registry.read()), false);

  await registry.setKeepOn("shop", true);
  assert.equal((await shop()).keepOn, true);
  await registry.ensure((await shop()).dir);
  await registry.setRun("shop", null);
  assert.equal((await shop()).keepOn, true);
  await registry.setKeepOn("shop", false);
  assert.equal("keepOn" in (await shop()), false);
  await assert.rejects(registry.setKeepOn("nope", true), /no project called "nope"/);
});

test("a stop for not being used keeps after how long that was", async (t) => {
  const { registry, shop } = await withRuns(t);
  const start = { command: ["vite"], cwd: "/" };
  const stopped = async (how: "idle" | "one") => {
    const run = { pid: process.pid, startedAt: Date.now(), background: true, start };
    await registry.setRun("shop", run);
    await registry.noteStop("shop", run.pid, how);
    await registry.setRun("shop", null);
    const { lastRun } = await shop();
    return [lastRun?.idle, lastRun?.idleHours];
  };
  assert.deepEqual(await stopped("idle"), [true, 4]);
  await registry.setIdleHours(0.5);
  assert.deepEqual(await stopped("idle"), [true, 0.5]);
  assert.deepEqual(await stopped("one"), [undefined, undefined]);
  await registry.setIdleHours(0);
  assert.deepEqual(await stopped("idle"), [true, undefined], "switched off meanwhile");
});

test("the ports are given back when a person stops a project, or asks for them", async (t) => {
  const { registry, start } = await withRuns(t);
  const released = async (how: "idle" | "one" | "all") => {
    const run = { pid: process.pid, startedAt: Date.now(), background: true, start };
    await registry.setRun("shop", run);
    await registry.noteStop("shop", run.pid, how);
    await registry.setRun("shop", null);
    return (await registry.read()).portsReleasedAt;
  };
  assert.equal(await released("idle"), undefined);
  const began = Date.now();
  for (const how of ["one", "all"] as const) assert.ok(((await released(how)) as number) >= began);
  const before = (await registry.read()).portsReleasedAt as number;
  await registry.releasePorts();
  assert.ok(((await registry.read()).portsReleasedAt as number) >= before);
});

test("extras are noted in place, and stay with the last run", async (t) => {
  const { registry, start, shop } = await withRuns(t);
  const run = { ...now(), start };
  const extras: ExtraRun[] = [
    { name: "a", state: "running" },
    { name: "b", state: "running" },
  ];
  await registry.setRun("shop", { ...run, extras });
  await registry.noteExtra("shop", run.pid, { name: "a", state: "failed" });
  await registry.noteExtra("shop", run.pid + 1, { name: "b", state: "failed" });
  assert.deepEqual((await shop()).run?.extras, [{ name: "a", state: "failed" }, extras[1]]);
  await registry.setRun("shop", null);
  assert.deepEqual((await shop()).lastRun?.extras, start.extras);
});

test("what a person chose is kept until they choose nothing", async (t) => {
  const { registry, dir, start, shop } = await withRuns(t);
  const { extras } = start;
  await registry.setSetup("shop", { start, extras });
  assert.deepEqual((await shop()).setup, { start: { command: ["vite"], cwd: dir }, extras });
  await registry.setSetup("shop", { extras });
  assert.deepEqual((await shop()).setup, { extras });
  await assert.rejects(
    registry.setSetup("shop", { extras: [...extras, ...extras] }),
    /a name of its own.*Nothing was changed/,
  );
  assert.deepEqual((await shop()).setup, { extras });
  await registry.setSetup("shop", { extras: [] });
  assert.equal("setup" in (await shop()), false);
});

test("what the worktrees start with is kept apart, so that an older Portmates keeps it", async (t) => {
  const { registry, dir, start, shop } = await withRuns(t);
  await registry.setWorktreeScript("shop", "dev:local");
  assert.equal((await shop()).worktreeScript, "dev:local");
  // An older one writes setup anew, and whatever else it doesn't know as it was.
  await registry.setSetup("shop", { start: { command: ["vite"], cwd: dir }, extras: [] });
  await registry.setSetup("shop", { extras: [] });
  await registry.setRun("shop", { ...now(), start });
  await registry.setRun("shop", null);
  await registry.ensure(dir);
  assert.equal((await shop()).worktreeScript, "dev:local");
  for (const script of ["", "--help", "a\0b"]) {
    await assert.rejects(registry.setWorktreeScript("shop", script), /Nothing was changed/);
  }
  const written = JSON.parse(readFileSync(registryFile(), "utf8"));
  for (const worktreeScript of [5, "", "--help", null, ["dev"]]) {
    const checkouts = [{ ...written.checkouts[0], worktreeScript }];
    writeFileSync(registryFile(), JSON.stringify({ ...written, checkouts }));
    assert.equal("worktreeScript" in (await shop()), false, "a strange one is left out");
  }
  writeFileSync(registryFile(), JSON.stringify(written));
  await registry.setWorktreeScript("shop", null);
  assert.equal("worktreeScript" in (await shop()), false);
});

test("whether worktrees install, and what was installed, are kept as the rest is", async (t) => {
  const { registry, dir, start, shop } = await withRuns(t);
  await registry.setInstallInWorktrees("shop", true);
  await registry.setSetup("shop", { start: { command: ["vite"], cwd: dir }, extras: [] });
  await registry.setSetup("shop", { extras: [] });
  await registry.setRun("shop", { ...now(), start });
  await registry.setRun("shop", null);
  await registry.ensure(dir);
  assert.equal((await shop()).installInWorktrees, true);
  await assert.rejects(registry.setInstallInWorktrees("nope", true), /no project called "nope"/);

  const run = now();
  await registry.setRun("shop", run);
  const install = { command: ["npm", "ci"], dir, startedAt: Date.now(), next: start };
  assert.equal(await registry.noteInstalling("shop", run.pid, install, true), true);
  assert.deepEqual((await shop()).run?.install, install);
  assert.equal((await shop()).installed?.lockfile, undefined, "unfinished until its end");
  assert.equal((await shop()).installed?.dir, dir);
  assert.deepEqual((await shop()).lastRun?.command, start.command);
  const installed = { dir, at: 1, lockfile: "abc", folder: { id: "1", changedAt: 2 } };
  await registry.noteInstalled("shop", run.pid, { isReady: true, installed });
  assert.ok((await shop()).run?.install?.endedAt);
  assert.deepEqual((await shop()).installed, installed);

  const written = JSON.parse(readFileSync(registryFile(), "utf8"));
  const [first] = written.checkouts;
  for (const strange of [5, "yes", null, {}, { dir: 1 }]) {
    const odd = { installInWorktrees: strange, installed: strange };
    const checkouts = [{ ...first, ...odd, run: { ...first.run, install: strange } }];
    writeFileSync(registryFile(), JSON.stringify({ ...written, checkouts }));
    const read = await shop();
    assert.equal("installInWorktrees" in read || "installed" in read, false);
    assert.equal(read.run?.install, undefined);
    assert.equal(read.run?.pid, run.pid, "the rest of the run stays");
  }
  writeFileSync(registryFile(), JSON.stringify(written));
  await registry.setRun("shop", null);
  await registry.setInstallInWorktrees("shop", false);
  assert.equal("installInWorktrees" in (await shop()), false);
  assert.deepEqual((await shop()).installed, installed);
});

test("a chosen port counts until it is taken back, and keeps the private one", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  const { ports: before } = await registry.ensure(dir);
  const privatePort = before[0]?.privatePort;
  const shop = async () => (await registry.read()).checkouts[0] as Checkout;
  await registry.setPort("shop", 4519);
  // At once, so that lists show it.
  assert.deepEqual((await shop()).ports, [{ app: "web", publicPort: 4519, privatePort }]);
  assert.deepEqual((await registry.ensure(dir)).ports, (await shop()).ports);
  assert.deepEqual(readdirSync(dir), [], "nothing is written into the project");

  // The two choices leave each other alone.
  await registry.setSetup("shop", { start: { command: ["vite"], cwd: dir }, extras: [] });
  await registry.setSetup("shop", { extras: [] });
  assert.equal((await shop()).chosenPort, 4519);

  for (const port of [80, 42_000, 70_000, 1.5]) {
    await assert.rejects(registry.setPort("shop", port), /can't be a project's port/);
  }
  await assert.rejects(registry.setPort("nope", 4519), /no project called "nope"/);
  await registry.setPort("shop", null);
  assert.deepEqual((await shop()).ports, before);
  assert.equal("chosenPort" in (await shop()), false);
});

test("a running project gets its chosen port at its next run", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  await registry.setRun("shop", { pid: process.pid, startedAt: Date.now() });
  await registry.setPort("shop", 4519);
  assert.equal((await registry.ensure(dir)).ports[0]?.publicPort, 3000);
  await registry.setRun("shop", null);
  assert.equal((await registry.ensure(dir)).ports[0]?.publicPort, 4519);
});

test("a portmates.json that names ports counts before a chosen one", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  await registry.ensure(dir);
  await registry.setPort("shop", 4519);
  const publicPorts = async () => (await registry.ensure(dir)).ports.map((port) => port.publicPort);
  config(dir, { name: "shop" });
  assert.deepEqual(await publicPorts(), [4519], "this one names none");
  config(dir, { apps: { web: { port: 3005 }, admin: { port: 3006 } } });
  assert.deepEqual(await publicPorts(), [3005, 3006]);
  rmSync(join(dir, "portmates.json"));
  assert.deepEqual(await publicPorts(), [4519]);
});

test("a worktree follows its main checkout's port until it has its own", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  const registry = openRegistry();
  await registry.ensure(main);
  await registry.setPort("shop", 4519);
  const port = async () => (await registry.ensure(tree)).ports[0]?.publicPort;
  assert.equal(await port(), 4519);
  await registry.setPort("shop-fix", 4520);
  assert.equal(await port(), 4520);
  await registry.setPort("shop", 4521);
  assert.equal(await port(), 4520);
  await registry.setPort("shop-fix", null);
  assert.equal(await port(), 4521);
});

test("a chosen port that makes no sense is left out", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  const shop = await registry.ensure(dir);
  for (const chosenPort of ["4519", 80, 42_001, null]) {
    const checkouts = [{ ...shop, chosenPort }];
    writeFileSync(registryFile(), JSON.stringify({ version: 1, checkouts, defaultName: null }));
    assert.deepEqual((await registry.read()).checkouts, [shop]);
  }
});

test("a worktree registered earlier gets its main checkout and its ports, not a new name", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "gallery");
  const tree = join(root, "bug-1", "gallery");
  git(main, "worktree", "add", "-q", tree);
  const registry = openRegistry();
  const { mainDir, ...first } = await registry.ensure(tree);
  assert.equal(mainDir, main);
  const earlier = { ...first, name: "gallery-gallery" };
  writeFileSync(
    registryFile(),
    JSON.stringify({ version: 1, checkouts: [earlier], defaultName: null }),
  );
  config(main, { apps: { web: { port: 3005 } } });
  const { privatePort } = first.ports[0] as PortMapping;
  assert.deepEqual(await registry.ensure(tree), {
    ...earlier,
    mainDir: main,
    ports: [{ app: "web", publicPort: 3005, privatePort }],
  });
});

test("a last run that makes no sense is left out, and everything else stays", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  const shop = await registry.ensure(dir);
  const good = { command: ["x"], cwd: dir, startedAt: 1, background: true, failed: false };
  const write = (extra: object) =>
    writeFileSync(
      registryFile(),
      JSON.stringify({ version: 1, checkouts: [{ ...shop, ...extra }], defaultName: "shop" }),
    );
  const read = async () => (await registry.read()).checkouts;
  const extra = { name: "a", command: ["x"] };
  for (const [key, values] of Object.entries({
    mainDir: ["here", 1, null],
    keepOn: [false, "yes", 1, null],
    autostart: [false, "yes", 1, null],
    setup: [null, {}, { extras: [{}] }, { start: { command: ["x"] }, extras: [] }],
  })) {
    for (const value of values) {
      write({ [key]: value });
      assert.deepEqual(await read(), [shop], `${key} ${JSON.stringify(value)}`);
    }
  }
  write({ lastRun: good });
  assert.deepEqual(await read(), [{ ...shop, lastRun: good }]);
  for (const lastRun of [
    null,
    "vite",
    { ...good, command: [] },
    { ...good, command: [""] },
    { ...good, command: "vite" },
    { ...good, command: ["x", 1] },
    { ...good, command: ["x\0"] },
    { ...good, cwd: "apps/web" },
    { ...good, startedAt: "today" },
    { ...good, background: undefined },
    { ...good, failed: 1 },
    { ...good, endedAt: "now" },
    { ...good, resume: "yes" },
    { ...good, idle: 1 },
    { ...good, extras: "dev:convex" },
    { ...good, extras: [{ name: "a", command: [] }] },
    { ...good, extras: [{ name: "", command: ["x"] }] },
    { ...good, extras: [extra, extra] },
  ]) {
    write({ lastRun });
    assert.deepEqual(await read(), [shop], JSON.stringify(lastRun));
  }
  const run = { pid: process.pid, startedAt: Date.now() };
  const strange = { start: { command: [] }, background: "yes", extras: [1], stop: 2 };
  for (const more of [
    { usedAt: "now", elsewhere: 5173 },
    { usedAt: null, elsewhere: ["5173"] },
    { usedAt: 0, elsewhere: [5173, 42000] },
  ]) {
    write({ run: { ...run, ...strange, ...more } });
    assert.deepEqual(await read(), [{ ...shop, run }], "the run itself still counts");
  }
  await registry.setDefault(null);
  assert.deepEqual(await read(), [{ ...shop, run }]);

  for (const idleHours of [-1, "4", null]) {
    const state = { version: 1, checkouts: [shop], defaultName: null };
    writeFileSync(registryFile(), JSON.stringify({ ...state, idleHours }));
    assert.deepEqual(await registry.read(), state, JSON.stringify(idleHours));
  }
});

const checkout = (run: Checkout["run"]): Checkout => ({
  name: "shop",
  dir: "/shop",
  ports: [{ app: "web", publicPort: 3000, privatePort: 42000 }],
  run,
});

test("isRunning: no run, this process, and an ended process", async () => {
  assert.equal(isRunning(checkout(null)), false);
  assert.equal(isRunning(checkout(now())), true);

  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  await once(child, "spawn");
  const run = { pid: child.pid as number, startedAt: Date.now() };
  assert.equal(isRunning(checkout(run)), true);
  await stop(child);
  assert.equal(isRunning(checkout(run)), false);
});

test("isRunning: a pid now used by a later process is not our run", () => {
  assert.equal(isRunning(checkout({ pid: process.pid, startedAt: Date.now() - 3_600_000 })), false);
  assert.equal(isRunning(checkout({ pid: 1, startedAt: 1 })), false, "someone else's process");
});

test("isRunning: an exited process its parent hasn't collected is not running", async (t) => {
  // The shell starts a child and then becomes `sleep`, which never collects it.
  const parent = spawn("/bin/sh", ["-c", "/usr/bin/true & echo $!; exec /bin/sleep 60"]);
  t.after(() => stop(parent));
  const [pid] = await once(parent.stdout, "data");
  const deadline = Date.now() + 5000;
  // A new startedAt each time, so that no earlier answer is reused.
  while (isRunning(checkout({ pid: Number(pid), startedAt: Date.now() }))) {
    assert.ok(Date.now() < deadline, "still counted as running");
    await setImmediate();
  }
});
