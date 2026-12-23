// What a run leaves behind when `portmates run` itself is killed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { readOutput, startInBackground } from "../../src/background.ts";
import { endLeftovers, isGone } from "../../src/leftovers.ts";
import { answersOn } from "../../src/listeners.ts";
import type { ProcessInfo } from "../../src/processes.ts";
import type { Checkout } from "../../src/types.ts";
import {
  FakeRegistry,
  fixture,
  folder,
  isAlive,
  mapping,
  type RunSettings,
  run,
  until,
} from "./helpers.ts";
import { realHome } from "./home.ts";

const { project } = await realHome(3);

const FILES = {
  // Says who it is, and that it was asked to end.
  "wait.cjs": `const { createServer } = require("node:http");
    const [name, port, how] = process.argv.slice(2);
    const say = (text) => process.stdout.write(text + "\\n");
    process.on("SIGTERM", () => { say(name + " was asked"); if (how !== "deaf") process.exit(); });
    const up = () => say(name + " " + process.pid);
    if (port) createServer((_, response) => response.end(name)).listen(Number(port), up);
    else { up(); setInterval(() => {}, 1000); }`,
  // As daemons do: the process that starts it ends at once.
  "leave.cjs": `require("node:child_process")
    .spawn("node", ["wait.cjs", "daemon"], { detached: true, stdio: "inherit" })
    .unref();`,
  "main.cjs": `const { spawn } = require("node:child_process");
    const options = { detached: true, stdio: "inherit" };
    spawn("node", ["wait.cjs", "app", process.env.PORT], options);
    spawn("sh", ["-c", "node wait.cjs helper; true"], options);
    spawn("node", ["leave.cjs"], options);
    // The marker is in its arguments, but not in its environment.
    const { PATH, PORTMATES_RUN } = process.env;
    const argument = "PORTMATES_RUN=" + PORTMATES_RUN;
    spawn("node", ["wait.cjs", "stranger", "", argument], { ...options, env: { PATH } });
    if (process.argv[2]) spawn("node", ["--no-warnings", ...process.argv.slice(2)], options);
    console.log("main " + process.pid);`,
};
const OWN = ["main", "app", "helper"];
const OTHERS = ["daemon", "stranger"];

/** Runs main.cjs in the background, with `args`. */
async function start(t: TestContext, ...args: string[]) {
  const p = project(t);
  for (const [name, content] of Object.entries(FILES)) await writeFile(join(p.dir, name), content);
  await startInBackground(p.checkout, p.starting("node", "main.cjs", ...args));
  const names = [...OWN, ...OTHERS];
  const pids = await Promise.all(names.map(p.number));
  t.after(() => {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  return { ...p, alive: () => names.filter((_, index) => isAlive(pids[index] as number)) };
}

const TOLD = "was cut off and had left 4 programs running. Portmates has ended them.";

it("is ended by the proxy, with SIGTERM first, and nothing else is", async (t) => {
  const other = project(t);
  const input = { checkout: other.checkout, start: other.server, stay: true };
  const [p, twin] = await Promise.all([
    start(t, fixture("start.ts"), JSON.stringify(input)),
    start(t, "wait.cjs", "same"),
  ]);
  const server = await other.number("server");
  process.kill((await p.run())?.pid as number, "SIGKILL");
  // The one more is what started the other project, and was still there.
  const told = TOLD.replace("4", "5");
  await until("a word about it", async () => (await readOutput(p.name)).includes(told));
  assert.deepEqual(p.alive(), OTHERS);
  for (const name of ["app", "helper"]) {
    assert.match(await readOutput(p.name), new RegExp(`^${name} was asked$`, "m"));
  }
  assert.equal(await answersOn(p.privatePort), false);
  assert.ok(isAlive(server));
  assert.deepEqual(twin.alive(), [...OWN, ...OTHERS]);
});

/**
 * Runs main.cjs without a proxy, until all it starts is there. Its run is in the process
 * group of this test, as it is in another program's when a script starts it, such as npm.
 */
async function runMain(t: TestContext, settings: Omit<RunSettings, "command">, ...args: string[]) {
  // Below a shell, whose environment macOS doesn't show.
  const command = ["sh", "-c", 'node main.cjs "$@"; true', "sh", ...args];
  const project = run(t, { ...settings, command });
  const names = [...OWN, ...(args.length > 0 ? ["deaf"] : []), ...OTHERS];
  const pids = await Promise.all(names.map(project.number));
  t.after(() => {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  const alive = () => names.filter((_, index) => isAlive(pids[index] as number));
  const recorded = project.runs.at(-1) ?? null;
  return { project, main: pids[0] as number, alive, names, recorded };
}

it("is ended by the next start, when the proxy didn't do it", async (t) => {
  const settings = { cwd: await folder(t, FILES), ports: [await mapping()] };
  const first = await runMain(t, settings, "wait.cjs", "deaf", "", "deaf");
  first.project.child.kill("SIGKILL");
  await until("the end of the run", () => first.project.child.signalCode);
  assert.deepEqual(first.alive(), first.names);

  const next = run(t, { ...settings, recorded: first.recorded, command: ["node", "-e", ""] });
  await next.result;
  assert.deepEqual(first.alive(), OTHERS);
  // The shell that started main.cjs as well.
  assert.ok(next.stderr.includes(TOLD.replace("4", "6")), next.stderr);
  for (const name of ["app", "deaf"]) {
    assert.match(first.project.stdout, new RegExp(`^${name} was asked$`, "m"));
  }
});

it("is at least what keeps the port, when the command was killed as well", async (t) => {
  const settings = { cwd: await folder(t, FILES), ports: [await mapping()] };
  const first = await runMain(t, settings);
  first.project.child.kill("SIGKILL");
  process.kill(first.main, "SIGKILL");
  await until("the end of both", () => first.project.child.signalCode && !isAlive(first.main));
  const next = run(t, { ...settings, recorded: first.recorded, command: ["node", "-e", ""] });
  assert.equal((await next.result).code, 0);
  // Whether the helper left on purpose can't be told any more.
  assert.deepEqual(first.alive(), ["helper", ...OTHERS]);
});

it("is left alone while the run is there, and ended when only its number is", async (t) => {
  // Its group has its number. The two orphans in it carry the marker of a run with that number:
  // one that is this process, and one from an hour earlier.
  const dir = await folder(t, {
    "wait.cjs": `console.log(process.argv[2] + " " + process.pid); setInterval(() => {}, 1000);`,
    "run.cjs": `const { spawn } = require("node:child_process");
      const now = Date.now();
      for (const [name, at] of [["now", now], ["earlier", now - 3_600_000]]) {
        const env = { ...process.env, PORTMATES_RUN: process.pid + "-" + at, PORTMATES_GROUP: process.pid };
        spawn("sh", ["-c", "node wait.cjs " + name + " &"], { env, stdio: "inherit" });
      }
      console.log("at " + now);
      setInterval(() => {}, 1000);`,
  });
  const leader = spawn("node", ["run.cjs"], { cwd: dir, detached: true });
  let output = "";
  leader.stdout.on("data", (data) => {
    output += data;
  });
  const number = async (label: string) =>
    Number((await until(label, () => new RegExp(`^${label} (\\d+)`, "m").exec(output)))[1]);
  const [now, earlier, at] = [await number("now"), await number("earlier"), await number("at")];
  const pid = leader.pid as number;
  t.after(() => {
    for (const one of [pid, now, earlier]) if (isAlive(one)) process.kill(one, "SIGKILL");
  });
  const checkout = (startedAt: number): Checkout => ({
    ...{ name: "bakery", dir, ports: [] },
    run: { pid, startedAt },
  });
  const end = (one: Checkout, ...others: Checkout[]) =>
    endLeftovers(new FakeRegistry([one, ...others]), one);

  assert.equal(await end(checkout(at)), null);
  process.kill(pid, "SIGSTOP");
  assert.equal(await end(checkout(at)), null, "slow isn't gone");
  assert.ok(isAlive(now) && isAlive(earlier));
  assert.match((await end(checkout(at - 3_600_000))) ?? "", /^The last run of bakery .* a program/);
  assert.deepEqual([pid, now, earlier].filter(isAlive), [pid, now]);
  const exited = once(leader, "exit");
  leader.kill("SIGKILL");
  await exited;
  const nested = { ...checkout(at), name: "other", run: { pid: now, startedAt: Date.now() } };
  assert.equal(await end(checkout(at), nested), null, "another project in the same terminal");
  assert.ok(isAlive(now));
  assert.match((await end(checkout(at))) ?? "", /a program running/);
  assert.ok(!isAlive(now));
});

it("is never who asks for it", async (t) => {
  const script = `const run = process.pid + "-" + Date.now();
    const env = { ...process.env, PORTMATES_RUN: run, PORTMATES_GROUP: process.pid };
    const command = '"$0" --no-warnings "$1" "$2" &';
    const args = ["-c", command, process.execPath, ${JSON.stringify(fixture("ask-leftovers.ts"))}, run];
    require("node:child_process").spawn("sh", args, { env, stdio: "inherit" });
    setInterval(() => {}, 1000);`;
  const leader = spawn("node", ["-e", script], { detached: true });
  t.after(() => leader.kill("SIGKILL"));
  let output = "";
  leader.stdout.on("data", (data) => {
    output += data;
  });
  await until("the asker", () => /^asker \d/m.test(output));
  leader.kill("SIGKILL");
  await once(leader, "close");
  assert.match(output, /^answer 0$/m);
});

it("is only looked for when the run is certainly gone", async () => {
  const one = { parent: 1, group: 1, user: 501, zombie: false, command: "node" };
  const me: ProcessInfo = { ...one, pid: process.pid, startedAt: 0 };
  // No process has this number: macOS stops below 100,000.
  const run = { pid: 999_999, startedAt: 50_500 };
  const same: ProcessInfo = { ...one, pid: run.pid, startedAt: 50_000 };
  assert.equal(isGone(run, [me]), true);
  assert.equal(isGone(run, []), false, "ps couldn't run");
  assert.equal(isGone({ ...run, pid: process.ppid }, [me]), false, "ps left it out");
  assert.equal(isGone(run, [me, same]), false);
  assert.equal(isGone(run, [me, { ...same, zombie: true }]), true);
  assert.equal(isGone(run, [me, { ...same, startedAt: 60_000 }]), true, "a later process");
});
