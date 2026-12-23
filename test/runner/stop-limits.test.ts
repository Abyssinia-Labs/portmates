// How long a stop waits, with a clock of its own so that nobody has to.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import { findProgram, stopProgram, stopProject } from "../../src/stop.ts";
import type { Program } from "../../src/types.ts";
import { freePort, isAlive, mapping } from "./helpers.ts";

const home = mkdtempSync(join(tmpdir(), "portmates limits "));
process.env.PORTMATES_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

/** A server that ignores SIGTERM. */
async function stubborn(t: TestContext, port: number): Promise<Program> {
  const script = `process.on("SIGTERM", () => {});
    require("node:net").createServer().listen(${port}, () => console.log("up"));`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  return (await findProgram(child.pid as number)) as Program;
}

/**
 * Runs `stop` on a clock that needs no real time, and gives its error and how long it took.
 * That clock leaves no time for anything real: what has to happen before it runs out goes in
 * `first`, and the clock stands still until then.
 */
async function hurried(t: TestContext, stop: () => Promise<void>, first?: Promise<unknown>) {
  const began = Date.now();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: began });
  syncBuiltinESMExports();
  let error: Error | undefined;
  let done = false;
  const stopped = stop()
    .catch((reason) => {
      error = reason;
    })
    .finally(() => {
      done = true;
    });
  await Promise.race([first, stopped]);
  while (!done) {
    t.mock.timers.tick(50);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await stopped;
  const took = Date.now() - began;
  t.mock.timers.reset();
  syncBuiltinESMExports();
  return { error, took };
}

test("a program gets 5 seconds, then the person gets the kill -9 command", async (t) => {
  const port = await freePort();
  const program = await stubborn(t, port);
  const { error, took } = await hurried(t, () => stopProgram(program, port));
  assert.equal(error?.name, "PortmatesError");
  assert.match(
    error?.message ?? "",
    new RegExp(`hasn't ended after 5 .*: kill -9 ${program.pid}$`),
  );
  assert.ok(took >= 5_000, `${took}`);
  assert.ok(isAlive(program.pid));
});

test("a project gets 15 seconds, then the person hears what to do", async (t) => {
  const { pid } = await stubborn(t, await freePort());
  const ports = [await mapping()];
  const checkout = { name: "bakery", dir: "/", ports, run: { pid, startedAt: Date.now() } };
  const { error, took } = await hurried(t, () => stopProject(checkout));
  assert.equal(error?.name, "PortmatesError");
  assert.match(error?.message ?? "", /^bakery \(process \d+\) hasn't ended after 15 .*Ctrl-C/);
  assert.ok(took >= 15_000, `${took}`);
  assert.ok(isAlive(pid));
});

test("a project whose port stays in use says by what", { timeout: 20_000 }, async (t) => {
  const port = await mapping();
  const holder = await stubborn(t, port.privatePort);
  const ending = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"]);
  t.after(() => ending.kill("SIGKILL"));
  await once(ending.stdout, "data");
  const run = { pid: ending.pid as number, startedAt: Date.now() };
  const checkout = { name: "bakery", dir: "/", ports: [port], run };
  const { error } = await hurried(t, () => stopProject(checkout), once(ending, "exit"));
  assert.match(
    error?.message ?? "",
    new RegExp(`^bakery has ended, but its port ${port.privatePort} .*: kill ${holder.pid}$`),
  );
});
