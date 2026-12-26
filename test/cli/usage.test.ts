import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { type TestContext, test } from "node:test";
import { listProcesses, type MeasuredProcess, markerOf } from "../../src/processes.ts";
import type { Checkout, Usage } from "../../src/types.ts";
import { readFootprints, watchUsage } from "../../src/usage.ts";
import { isAlive, until } from "../runner/helpers.ts";

const MB = 1024 * 1024;
const BEGAN = 1_700_000_000_000;

const project = (name: string, pid: number, startedAt = BEGAN + 300): Checkout => ({
  name,
  dir: `/projects/${name}`,
  ports: [{ app: "web", publicPort: 3000, privatePort: 42_000 + pid }],
  run: { pid, startedAt },
});

const one = (pid: number, parent: number, about: Partial<MeasuredProcess> = {}) => ({
  pid,
  parent,
  group: 100,
  user: 501,
  zombie: false,
  startedAt: BEGAN,
  command: "node",
  cpu: 0,
  resident: 10 * MB,
  ...about,
});

/** What every complete list has. */
const self = one(process.pid, 1, { group: process.pid, cpu: 99_000 });

/** A watch on pretended processes, with a clock that only moves when it is told to. */
function setUp(t: TestContext) {
  let now = 1_000_000;
  t.mock.method(performance, "now", () => now);
  const mac = {
    processes: (): Promise<MeasuredProcess[]> => Promise.resolve([self]),
    footprints: new Map<number, number>(),
    looks: 0,
  };
  const watch = watchUsage({
    processes: () => {
      mac.looks++;
      return mac.processes();
    },
    footprints: async () => mac.footprints,
  });
  /** Has the watch look at these processes after so many ms, and gives what it found. */
  const look = async (after: number, running: Checkout[], ...all: MeasuredProcess[]) => {
    mac.processes = async () => [self, ...all];
    now += after;
    const { looks } = mac;
    watch.of(running);
    assert.equal(mac.looks, looks + 1);
    // Everything pretended answers without waiting for anything outside.
    await new Promise(setImmediate);
    return watch.of(running);
  };
  return { mac, watch, look, pass: (ms: number) => (now += ms) };
}

const cpuOf = (found: Map<string, Usage>, name = "shop") => found.get(name)?.cpu;

test("adds up all processes of a project; CPU needs two looks", async (t) => {
  const { mac, watch, look } = setUp(t);
  const shop = project("shop", 100);
  mac.footprints = new Map([
    [100, 40 * MB],
    [101, 300 * MB],
  ]);
  const processes = (cpu: number) => [
    one(100, 1, { cpu: 200 }),
    one(101, 100, { cpu }),
    // macOS doesn't tell the footprint of this one, so what ps says counts.
    one(102, 101, { cpu, resident: 7 * MB, user: 0 }),
    one(900, 1, { cpu, group: 900, resident: 5000 * MB }),
  ];
  assert.deepEqual(watch.of([shop]), new Map());
  await new Promise(setImmediate);
  const first = await look(5000, [shop], ...processes(1000));
  assert.deepEqual(first, new Map([["shop", { memory: 347 * MB, cpu: null }]]));
  const second = await look(2000, [shop], ...processes(2000));
  assert.deepEqual(second, new Map([["shop", { memory: 347 * MB, cpu: 100 }]]));
});

test("looks every few seconds, and only while something runs", async (t) => {
  const { mac, watch, look, pass } = setUp(t);
  const shop = project("shop", 100);
  watch.of([]);
  assert.equal(mac.looks, 0);
  await look(0, [shop], one(100, 1));
  await look(1500, [shop], one(100, 1));
  pass(4900);
  watch.of([shop]);
  assert.equal(mac.looks, 2);
  // A project that has just started doesn't wait so long.
  watch.of([shop, project("blog", 200)]);
  assert.equal(mac.looks, 3);
  await new Promise(setImmediate);
  await look(5000, [shop], one(100, 1));
});

test("processes that come and go between looks", async (t) => {
  const { look } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1), one(101, 100, { cpu: 60_000 }), one(700, 1, { cpu: 50_000 }));
  const later = BEGAN + 60_000;
  const came = await look(
    2000,
    [shop],
    one(100, 1),
    // 101 ended with all its time. This one began since.
    one(103, 100, { cpu: 500, startedAt: later }),
    // Was there before, but wasn't the project's: only what it used since counts.
    one(700, 100, { cpu: 50_500 }),
  );
  assert.equal(cpuOf(came), 50);
  assert.equal(cpuOf(await look(5000, [shop], one(100, 1))), 0);
});

test("a number that is used again is another process", async (t) => {
  const { look } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1), one(101, 100, { cpu: 100 }), one(102, 100, { cpu: 80_000 }));
  const later = BEGAN + 60_000;
  const found = await look(
    2000,
    [shop],
    one(100, 1),
    one(101, 100, { cpu: 600, startedAt: later }),
    one(102, 100, { cpu: 400, startedAt: later }),
  );
  assert.equal(cpuOf(found), 50);

  // The run's own number: its project isn't there any more, whatever the registry says.
  const reused = await look(5000, [shop], one(100, 1, { startedAt: later }), one(101, 100));
  assert.deepEqual(reused, new Map());
  // And another run of the project begins anew.
  const again = project("shop", 100, later + 10);
  const restarted = one(100, 1, { startedAt: later, cpu: 900 });
  assert.equal(cpuOf(await look(1500, [again], restarted)), null);
});

test("never a negative number, nor more than this Mac has", async (t) => {
  const { look } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1, { cpu: 5000 }));
  assert.equal(cpuOf(await look(2000, [shop], one(100, 1, { cpu: 4000 }))), 0);
  const most = await look(5000, [shop], one(100, 1, { cpu: 1e9 }));
  assert.equal(cpuOf(most), 100 * availableParallelism());
});

test("begins anew after the Mac slept", async (t) => {
  const { watch, look, pass } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1));
  await look(2000, [shop], one(100, 1, { cpu: 1000 }));
  pass(3600_000);
  // Nothing old is shown either.
  assert.deepEqual(watch.of([shop]), new Map());
  await new Promise(setImmediate);
  assert.equal(cpuOf(watch.of([shop])), null);
  assert.equal(cpuOf(await look(2000, [shop], one(100, 1, { cpu: 2000 }))), 50);
});

test("a project started from inside another counts only for itself", async (t) => {
  const { look } = setUp(t);
  const outer = project("outer", 100);
  const inner = project("inner", 102);
  const inside = { group: 102 };
  const processes = [
    one(100, 1),
    one(101, 100),
    one(102, 101, inside),
    one(103, 102, inside),
    one(104, 103, inside),
  ];
  const found = await look(0, [outer, inner], ...processes);
  assert.equal(found.get("outer")?.memory, 20 * MB);
  assert.equal(found.get("inner")?.memory, 30 * MB);
});

test("without a complete answer of ps there is no usage, until it answers again", async (t) => {
  const { mac, watch, look, pass } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1));
  for (const processes of [
    async () => [],
    async () => [one(100, 1)],
    () => Promise.reject(new Error("no ps")),
  ]) {
    pass(5000);
    mac.processes = processes;
    watch.of([shop]);
    await new Promise(setImmediate);
    assert.deepEqual(watch.of([shop]), new Map());
  }
  assert.equal(cpuOf(await look(5000, [shop], one(100, 1))), null);
  assert.equal(cpuOf(await look(1500, [shop], one(100, 1))), 0);
});

test("a ps that hangs holds nothing up, and isn't started twice", async (t) => {
  const { mac, watch, look, pass } = setUp(t);
  const shop = project("shop", 100);
  await look(0, [shop], one(100, 1));
  await look(1500, [shop], one(100, 1));
  let answer = (_: MeasuredProcess[]) => {};
  mac.processes = () => new Promise((resolve) => (answer = resolve));
  pass(5000);
  assert.equal(cpuOf(watch.of([shop])), 0);
  pass(20_000);
  assert.equal(cpuOf(watch.of([shop])), 0);
  pass(10_000);
  assert.deepEqual(watch.of([shop]), new Map());
  assert.equal(mac.looks, 3);
  answer([self, one(100, 1)]);
  await new Promise(setImmediate);
  await look(1500, [shop], one(100, 1));
});

/** Starts what a run is: a group of its own, with the project's marker. Ends with the test. */
async function startRun(t: TestContext, script: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ["-e", script], {
    detached: true,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const pid = child.pid as number;
  t.after(async () => {
    process.kill(-pid, "SIGKILL");
    await until("the run to end", () => !isAlive(pid));
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  return { pid, output: () => output };
}

test("counts real processes, also what launchd has adopted", async (t) => {
  const holds = `const held = Buffer.alloc(100 * ${MB}, 1); console.log("up", process.pid);
    setInterval(() => held[0]++, 1e6);`;
  // The shell ends at once, so what it started has no parent of its own any more.
  const script = `require("node:child_process").spawn("/bin/sh",
    ["-c", '"$0" -e "$HOLDS" & exit 0', process.execPath], { stdio: "inherit" });
    setInterval(() => {}, 1e6);`;
  const shop = project("shop", 0, Date.now());
  const [name = "", value = ""] = markerOf(shop.ports).split("=");
  const run = await startRun(t, script, { [name]: value, HOLDS: holds });
  shop.run = { pid: run.pid, startedAt: Date.now() };
  const adopted = await until("it to hold its memory", () => Number(run.output().split(" ")[1]));
  await until("launchd to adopt it", async () => (await listProcesses(adopted))[0]?.parent === 1);

  const watch = watchUsage();
  const usage = await until("a look", () => watch.of([shop]).get("shop"));
  assert.equal(usage.cpu, null);
  assert.ok(usage.memory > 100 * MB && usage.memory < 500 * MB, `${usage.memory / MB} MB`);
});

test("reads footprints, and leaves out what macOS doesn't tell", async () => {
  // launchd belongs to root, and the last one isn't there.
  const found = await readFootprints([process.pid, 1, 99_999_999]);
  assert.deepEqual([...found.keys()], [process.pid]);
  const memory = found.get(process.pid) ?? 0;
  assert.ok(memory > 5 * MB && memory < 4096 * MB, `${memory / MB} MB`);
});
