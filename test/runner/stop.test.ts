import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, type TestContext } from "node:test";
import { findListeners } from "../../src/listeners.ts";
import { HEALTH_PATH, HEALTH_REPLY } from "../../src/proxy/server.ts";
import { findProgram, stopProgram, stopProject } from "../../src/stop.ts";
import type { Checkout, PortMapping, Program } from "../../src/types.ts";
import {
  fetchText,
  fixture,
  folder,
  freePort,
  isAlive,
  mapping,
  privateRangePort,
  run,
  runInTerminal,
  until,
} from "./helpers.ts";

const SERVER = fixture("server.cjs");

const home = realpathSync(mkdtempSync(join(tmpdir(), "portmates stop ")));
process.env.PORTMATES_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

/** Starts a program outside Portmates, and waits until it has written something. */
async function start(t: TestContext, args: string[], cwd?: string) {
  const child: ChildProcess = spawn(process.execPath, args, {
    ...(cwd && { cwd }),
    stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  const started = { child, pid: child.pid as number, output: "" };
  child.stdout?.on("data", (data) => {
    started.output += data;
  });
  await until("the program", () => started.output.includes("\n"));
  return started;
}

/** The arguments of a server that says how often it was asked to quit, and takes a moment for it. */
const countingServer = (port: number): string[] => [
  "-e",
  `let count = 0;
  process.on("SIGTERM", () => { count += 1; setTimeout(() => process.exit(50 + count), 300); });
  require("node:http").createServer((_, r) => r.end("x")).listen(${port}, () => console.log("up"));`,
];

const program = async (pid: number): Promise<Program> => {
  const found = await findProgram(pid);
  assert.ok(found);
  return found;
};

/** Its exit code, or the signal that ended it. */
async function ended(child: ChildProcess): Promise<number | string | null> {
  await until("the end", () => child.exitCode !== null || child.signalCode !== null);
  return child.exitCode ?? child.signalCode;
}

describe("findProgram", { concurrency: true }, () => {
  it("gives the name lsof gives, the folder and the start, and no arguments", async (t) => {
    const dir = join(await folder(t), "caffè \\ 日本\nx");
    await mkdir(dir);
    const port = await freePort();
    const { pid } = await start(t, [SERVER, String(port), "secret"], dir);
    const found = await program(pid);
    const [listener] = await findListeners([port]);
    assert.deepEqual(
      { ...found, startedAt: 0 },
      { pid, command: listener?.command, dir, startedAt: 0 },
    );
    const age = Date.now() - found.startedAt;
    assert.ok(age >= 0 && age < 60_000, `started ${age} ms ago`);
    assert.deepEqual(await program(pid), found, "the same each time");
  });

  it("knows less about another user's program, and nothing about one that ended", async (t) => {
    const launchd = await program(1);
    assert.deepEqual([launchd.command, launchd.dir], ["launchd", null]);
    const { child, pid } = await start(t, ["-e", "console.log(1)"]);
    await ended(child);
    assert.equal(await findProgram(pid), null);
  });
});

describe("stopProject", { concurrency: true }, () => {
  const checkoutOf = (ports: PortMapping[], pid: number, startedAt = Date.now()): Checkout => ({
    name: "bakery",
    dir: "/",
    ports,
    run: { pid, startedAt },
  });

  it("ends a bun --filter project in another terminal, with everything it started", async (t) => {
    const port = await mapping();
    const cwd = await folder(t, {
      "package.json": JSON.stringify({
        workspaces: ["web"],
        scripts: { dev: "bun --filter web dev" },
      }),
    });
    await mkdir(join(cwd, "web"));
    const scripts = { dev: `node "${SERVER}" ${port.publicPort} server` };
    await writeFile(join(cwd, "web/package.json"), JSON.stringify({ name: "web", scripts }));
    const terminal = runInTerminal(t, { cwd, ports: [port], command: ["bun", "run", "dev"] });
    await until("the server", () => fetchText(port.privatePort));
    const number = (label: string) =>
      until(label, () => new RegExp(`${label} (\\d+)`).exec(terminal.output)).then((m) =>
        Number(m[1]),
      );
    const [runner, server] = [await number("run"), await number("server")];

    await stopProject(checkoutOf([port], runner));
    assert.deepEqual([isAlive(runner), isAlive(server)], [false, false]);
    assert.equal(await fetchText(port.privatePort), null);
    // 128 + 15, as for any command ended by SIGTERM.
    assert.equal(await number("code"), 143);
  });

  it("asks the project only once when stopped several times at once", async (t) => {
    const port = await mapping();
    const command = ["node", ...countingServer(port.publicPort)];
    const project = run(t, { cwd: await folder(t), ports: [port], command });
    await until("the server", () => fetchText(port.privatePort));
    const checkout = checkoutOf([port], project.child.pid as number);
    // The last one comes when the first signal has certainly arrived.
    const first = [stopProject(checkout), stopProject(checkout)];
    await new Promise((resolve) => setTimeout(resolve, 100));
    await Promise.all([...first, stopProject(checkout)]);
    assert.equal((await project.result).code, 51);
  });

  it("doesn't wait for a parent that never collects its ended child", async (t) => {
    // The shell starts the run and then becomes sleep, which knows nothing about it.
    const script = "console.log(process.pid); setInterval(() => {}, 1000)";
    const parent = spawn("/bin/sh", [
      "-c",
      '"$0" -e "$1" & exec sleep 60',
      process.execPath,
      script,
    ]);
    t.after(() => parent.kill("SIGKILL"));
    let output = "";
    parent.stdout.on("data", (data) => {
      output += data;
    });
    const pid = Number(await until("the run", () => /^\d+\n/.exec(output)?.[0]));
    const began = performance.now();
    await stopProject(checkoutOf([await mapping()], pid));
    // Far from the 15 seconds it would take otherwise, and from the second or so it does.
    const took = performance.now() - began;
    assert.ok(took < 8_000, `took ${took} ms`);
    assert.ok(isAlive(pid), "it is still there for its parent, so this tested something");
  });

  it("is done when the project isn't running, and leaves a later process alone", async (t) => {
    const port = await mapping();
    await stopProject({ ...checkoutOf([port], 1), run: null });
    const { child, pid } = await start(t, ["-e", "console.log(1); setInterval(() => {}, 1000)"]);
    // The record is from before this process began, so the run had the same number once.
    await stopProject(checkoutOf([port], pid, Date.now() - 60_000));
    assert.ok(isAlive(pid));
    child.kill("SIGKILL");
    await ended(child);
    await stopProject(checkoutOf([port], pid));
  });
});

describe("stopProgram", { concurrency: true }, () => {
  it("ends the program and leaves its children alone", async (t) => {
    const port = await freePort();
    const script = `
      const { pid } = require("node:child_process").spawn(process.execPath,
        ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      require("node:net").createServer().listen(${port}, () => console.log(pid));`;
    const { child, pid, output } = await start(t, ["-e", script]);
    const childPid = Number(output);
    t.after(() => process.kill(childPid, "SIGKILL"));
    await stopProgram(await program(pid), port);
    assert.ok(!isAlive(pid));
    assert.equal(await ended(child), "SIGTERM");
    assert.ok(isAlive(childPid));
  });

  it("asks once when stopped twice at once, and is done when it already ended", async (t) => {
    const port = await freePort();
    const { child, pid } = await start(t, countingServer(port));
    const found = await program(pid);
    await Promise.all([stopProgram(found, port), stopProgram({ ...found }, port)]);
    assert.equal(await ended(child), 51);
    await stopProgram(found, port);
  });

  it("refuses when the number is a different process by now", async (t) => {
    const port = await freePort();
    const { pid } = await start(t, [SERVER, String(port), "x"]);
    const earlier = { ...(await program(pid)), command: "vite" };
    earlier.startedAt -= 1000;
    await assert.rejects(stopProgram(earlier, port), {
      name: "PortmatesError",
      message: /^vite \(process \d+\) has ended, and that number belongs to a different process/,
    });
    assert.ok(isAlive(pid));
  });

  it("refuses when the program let go of the port", async (t) => {
    const port = await freePort();
    const script = `const server = require("node:net").createServer();
      process.stdin.once("data", () => server.close(() => console.log("closed")));
      server.listen(${port}, () => console.log("up"));`;
    const started = await start(t, ["-e", script]);
    const found = await program(started.pid);
    started.child.stdin?.write("close\n");
    await until("the port to be free", () => started.output.includes("closed"));
    await assert.rejects(stopProgram(found, port), {
      name: "PortmatesError",
      message: new RegExp(`doesn't use port ${port} any more`),
    });
    assert.ok(isAlive(started.pid));
  });

  it("says in plain words that another user's program can't be stopped", async () => {
    await assert.rejects(stopProgram(await program(1), await freePort()), {
      name: "PortmatesError",
      message: /^launchd \(process 1\) belongs to another user of this Mac/,
    });
  });

  it("never signals a group, itself or the proxy", async (t) => {
    const port = await freePort();
    const own = createServer();
    await new Promise<void>((resolve) => own.listen(port, "127.0.0.1", resolve));
    t.after(() => own.close());
    const self = await program(process.pid);
    for (const pid of [0, -1, -process.pid, Number.NaN]) {
      await assert.rejects(stopProgram({ ...self, pid }, port), /isn't a process that can be/);
    }
    await assert.rejects(stopProgram(self, port), /is Portmates itself/);

    // One that is still starting, so it isn't in proxy.lock yet.
    const proxyPort = await freePort();
    const script = `require("node:http").createServer((q, r) =>
      r.end(q.url === ${JSON.stringify(HEALTH_PATH)} ? ${JSON.stringify(HEALTH_REPLY)} : ""))
      .listen(${proxyPort}, "127.0.0.1", () => console.log("up"));`;
    const { pid } = await start(t, ["-e", script]);
    await assert.rejects(stopProgram(await program(pid), proxyPort), /is Portmates itself/);
    assert.ok(isAlive(pid));
  });

  it("refuses the processes of a running project, also those without a parent", async (t) => {
    const [publicPort, privatePort] = [await freePort(), await privateRangePort()];
    // Without this file it would be given port 3000, which people's projects use.
    const config = JSON.stringify({ apps: { web: { port: publicPort } } });
    const cwd = await folder(t, { "portmates.json": config });
    const port = { app: "web", publicPort, privatePort };
    const checkout: Checkout = { name: "bakery", dir: cwd, ports: [port], run: null };
    const state = { version: 1, checkouts: [checkout], defaultName: null };
    await writeFile(join(home, "registry.json"), JSON.stringify(state));

    const [other, another] = [await freePort(), await freePort()];
    const node = `node "${SERVER}"`;
    const command = ["sh", "-c", `(${node} ${other} orphan &); ${node} ${another} direct; true`];
    const project = run(t, { cwd, ports: [port], command, realRegistry: true });
    await until("the run to begin", () => project.hasRead);
    project.child.send("go on");
    for (const [label, ownPort] of [
      ["orphan", other],
      ["direct", another],
    ] as const) {
      const pid = await project.number(label);
      await assert.rejects(stopProgram(await program(pid), ownPort), {
        name: "PortmatesError",
        message: /is part of bakery, which is running\..*portmates stop bakery$/,
      });
      assert.ok(isAlive(pid));
    }
  });
});
