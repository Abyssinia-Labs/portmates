// With the real registry and background runs, and a package manager that only pretends.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readOutput, type StartWishes, startInBackground } from "../../src/background.ts";
import { InstallFailed } from "../../src/install.ts";
import { installPackages } from "../../src/installer.ts";
import { listProcesses } from "../../src/processes.ts";
import { isInstalling, isRunning, openRegistry } from "../../src/registry.ts";
import { readProjects } from "../../src/status.ts";
import { stopProject } from "../../src/stop.ts";
import type { Checkout } from "../../src/types.ts";
import { git, repository, useOwnPorts } from "../registry/helpers.ts";
import { fetchText, fixture, freePort, isAlive, until } from "./helpers.ts";
import { realHome } from "./home.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const { root } = await realHome(0);
const registry = openRegistry();

const bin = join(root, "bin");
mkdirSync(bin);
for (const name of ["bun", "npm"]) symlinkSync(fixture("package-manager.mjs"), join(bin, name));
const PATH = `${bin}${delimiter}${process.env.PATH}`;

const LOCKFILE = "first\n";
const NEEDS = JSON.stringify({ dependencies: { vite: "7" }, scripts: { dev: "vite" } });

/** Main checkouts with a worktree each, whose private ports no other test has. */
const unused: { main: string; tree: string; port: number }[] = [];
for (let n = 1; n <= 17; n++) {
  const main = repository(root, `shop-${n}`);
  const tree = join(root, `shop-${n}-fix`);
  git(main, "worktree", "add", "-q", "-b", "fix", tree);
  for (const dir of [main, tree]) {
    writeFileSync(join(dir, "package.json"), NEEDS);
    writeFileSync(join(dir, "bun.lock"), LOCKFILE);
  }
  const port = await freePort();
  const { name } = await registry.ensure(main);
  await registry.setPort(name, port);
  await registry.ensure(tree);
  unused.push({ main, tree, port });
}
await useOwnPorts();

async function shop(t: TestContext, { how = "well", isOn = true } = {}) {
  const { main, tree, port } = unused.pop() as (typeof unused)[number];
  const find = async (dir: string) =>
    (await registry.read()).checkouts.find((one) => one.dir === dir) as Checkout;
  const recorded = () => find(tree);
  const { name } = await recorded();
  const { name: mainName } = await find(main);
  t.after(async () => stopProject(await recorded()));
  if (isOn) await registry.setInstallInWorktrees(mainName, true);
  const installs = (now: string) => writeFileSync(join(tree, "installs"), now);
  installs(how);
  const server = { command: ["node", fixture("server.cjs"), String(port), "server"], cwd: tree };
  const cli = (...args: string[]) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const env = { ...process.env, PATH };
      const all = ["--no-warnings", CLI, ...args];
      execFile(process.execPath, all, { cwd: tree, env }, (error, out, err) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
      );
    });
  return {
    main,
    tree,
    name,
    mainName,
    port,
    server,
    installs,
    recorded,
    cli,
    start: async (wishes?: StartWishes) =>
      startInBackground(await recorded(), server, { ...process.env, PATH }, wishes),
    log: () =>
      existsSync(join(tree, "installed.log"))
        ? readFileSync(join(tree, "installed.log"), "utf8")
            .split("\n")
            .slice(0, -1) // Only whole lines: the last one may still be on its way.
            .map((each) => JSON.parse(each))
        : [],
    has: (...path: string[]) => existsSync(join(tree, "node_modules", ...path)),
    answers: async () => fetchText((await recorded()).ports[0]?.privatePort as number),
    installing: () => until("the install", async () => isInstalling(await recorded())),
    stop: async () => stopProject(await recorded()),
  };
}

describe("installing the packages of a worktree", { concurrency: true }, () => {
  it("runs the lockfile's command before the project, once, without its port", async (t) => {
    const p = await shop(t);
    const seen: string[] = [];
    await p.start({
      onInstall: (name, { endedAt }) => seen.push(`${name} ${endedAt ? "ended" : "began"}`),
    });
    assert.deepEqual(seen, [`${p.name} began`, `${p.name} ended`]);
    await until("the server", async () => (await readOutput(p.name)).includes("server "));
    assert.equal(await p.answers(), "server");
    const [first, ...others] = p.log();
    assert.equal(others.length, 0);
    assert.equal(first.command, "bun install --frozen-lockfile");
    assert.equal(first.PORT, null);
    assert.doesNotMatch(first.NODE_OPTIONS ?? "", /port-hook/);
    assert.deepEqual(first.own.sort(), ["PORTMATES_GROUP", "PORTMATES_HOME", "PORTMATES_RUN"]);
    assert.match(
      await readOutput(p.name),
      /Installing the packages of .* with: bun install --frozen-lockfile\n.*2 packages installed\n.*Installed in \d+ seconds?\.\n.*server \d+/s,
    );
    assert.equal(readFileSync(join(p.tree, "bun.lock"), "utf8"), LOCKFILE);
    assert.equal(existsSync(join(p.main, "node_modules")), false, "never the main checkout");

    await p.stop();
    await p.start();
    assert.equal(p.log().length, 1, "they are there now");
    await p.stop();
    appendFileSync(join(p.tree, "bun.lock"), "second\n");
    await p.start();
    assert.equal(p.log().length, 2, "the lockfile changed since");
    assert.equal(p.log()[1].found, true, "that only adds to what is there");
    await p.stop();
    await p.start();
    assert.equal(p.log().length, 2);
  });

  it("leaves what a person installed alone, and doesn't install unless it was chosen", async (t) => {
    const p = await shop(t);
    mkdirSync(join(p.tree, "node_modules", "vite"), { recursive: true });
    await p.start();
    await p.stop();
    appendFileSync(join(p.tree, "bun.lock"), "second\n");
    await p.start();
    await p.stop();
    assert.deepEqual(p.log(), []);
    // A person's own install after one of ours.
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    await p.start();
    await p.stop();
    assert.equal(p.log().length, 1);
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    mkdirSync(join(p.tree, "node_modules", "vite"), { recursive: true });
    appendFileSync(join(p.tree, "bun.lock"), "third\n");
    await p.start();
    await p.stop();
    assert.equal(p.log().length, 1);

    await registry.setInstallInWorktrees(p.mainName, false);
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    const refused = await p.cli("start");
    assert.equal(refused.code, 1);
    assert.match(
      refused.err,
      new RegExp(`portmates setup ${p.mainName} --install-in-worktrees on\\n$`),
    );
    assert.equal(p.log().length, 1);
    await p.start({ isAsked: true });
    assert.equal(p.log().length, 2, "somebody said yes this time");
    assert.equal(
      (await registry.read()).checkouts.some(
        (one) => one.name === p.mainName && one.installInWorktrees,
      ),
      false,
    );
  });

  it("shows as installing meanwhile, and the start can be left at that", async (t) => {
    const p = await shop(t, { how: "waits" });
    await p.start({ leavesInstall: true });
    await p.installing();
    const { projects } = await readProjects({ registry, isRunning });
    const shown = projects.find(({ checkout }) => checkout.name === p.name);
    assert.equal(shown?.state, "installing");
    assert.deepEqual(shown?.checkout.run?.install?.next, p.server);
    assert.equal(shown?.checkout.run?.start, undefined, "its command hasn't started");
    writeFileSync(join(p.tree, "go"), "");
    await until("the start", async () => (await p.recorded()).run?.start);
    assert.equal(isInstalling(await p.recorded()), false);
  });

  it("start --wait says what happens, and its time counts from the server's start", async (t) => {
    const p = await shop(t, { how: "waits" });
    const waiting = p.cli(...["start", "--wait", "--timeout", "20", "--", ...p.server.command]);
    await p.installing();
    writeFileSync(join(p.tree, "go"), "");
    const { code, out, err } = await waiting;
    assert.deepEqual([code, err], [0, ""]);
    assert.match(
      out,
      /^Installing the packages of .* with: bun install --frozen-lockfile\nInstalled in \d+ seconds?\.\nStarted .* in the background with: .*\n.*\n.* is ready at http:.*\n$/,
    );
  });

  it("doesn't start the project when it fails, and begins anew the next time", async (t) => {
    const p = await shop(t, { how: "badly" });
    const { code, err } = await p.cli("start", "--", ...p.server.command);
    assert.equal(code, 1);
    assert.match(
      err,
      /wasn't started, because installing its packages failed\.\nThe last it printed:\n(.*\n)*? {2}error: no connection\n/,
    );
    assert.match(err, /run it yourself: cd .* && bun install --frozen-lockfile\n/);
    const { run, lastRun } = await p.recorded();
    assert.equal(run, null);
    assert.equal(lastRun?.failed, true);
    assert.equal(lastRun?.command.includes("server"), true, "so that the next start repeats it");
    assert.ok(p.has("half"));

    p.installs("well");
    await p.start();
    assert.equal(p.log()[1].found, false, "what was left had to go first");
    assert.equal(p.has("half"), true);
    assert.equal(await p.recorded().then(({ run }) => run?.start?.command[0]), "node");
  });

  it("says who has to act when the lockfile doesn't fit, and never loosens the command", async (t) => {
    const p = await shop(t, { how: "outdated" });
    await assert.rejects(p.start(), (error: Error) => {
      assert.ok(error instanceof InstallFailed);
      assert.match(
        error.message,
        /\n {2}error: lockfile had changes, but lockfile is frozen\nIts bun\.lock doesn't match its package\.json\./,
      );
      return true;
    });
    assert.deepEqual(
      p.log().map(({ command }) => command),
      ["bun install --frozen-lockfile"],
    );
    assert.equal(readFileSync(join(p.tree, "bun.lock"), "utf8"), LOCKFILE);
  });

  it("a restart installs what is missing, says so, and isn't one that can restart then", async (t) => {
    const p = await shop(t);
    await p.start();
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    p.installs("waits");
    const restarting = p.cli("restart", "--wait");
    await p.installing();
    const { projects } = await readProjects({ registry, isRunning });
    const seen = projects.find(({ checkout }) => checkout.name === p.name);
    assert.deepEqual([seen?.state, seen?.restartingSince], ["installing", undefined]);
    const again = await p.cli("restart");
    assert.equal(again.code, 1);
    assert.match(again.err, /installs its packages and starts after that, so there is nothing to/);

    writeFileSync(join(p.tree, "go"), "");
    const { code, out, err } = await restarting;
    assert.deepEqual([code, err], [0, ""]);
    assert.match(
      out,
      /^Installing the packages of .* with: bun install --frozen-lockfile\nInstalled in \d+ seconds?\.\nRestarted .* with: node .*\nReady at http:.*\n$/,
    );
    const [, second] = p.log();
    assert.deepEqual(second.own.sort(), ["PORTMATES_GROUP", "PORTMATES_HOME", "PORTMATES_RUN"]);
    assert.equal(await p.answers(), "server");
  });

  it("a restart goes on as it is when nobody chose to install", async (t) => {
    const p = await shop(t, { isOn: false });
    mkdirSync(join(p.tree, "node_modules", "vite"), { recursive: true });
    await p.start();
    const pid = (await p.recorded()).run?.pid;
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    const { code, err } = await p.cli("restart");
    assert.equal(code, 1);
    assert.match(
      err,
      /goes on as it is.*dependencies aren't installed.*--install-in-worktrees on/s,
    );
    assert.equal((await p.recorded()).run?.pid, pid);
    assert.deepEqual(p.log(), []);
  });

  it("a restart whose install fails says so, and the next start begins anew", async (t) => {
    const p = await shop(t);
    await p.start();
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    p.installs("badly");
    const { code, out, err } = await p.cli("restart");
    assert.equal(code, 1);
    assert.doesNotMatch(out, /Restarted/);
    assert.match(
      err,
      /was stopped to start again\.\n.* wasn't started, because installing its packages failed\.\nThe last it printed:\n(.*\n)*? {2}error: no connection\n/,
    );
    const { run, lastRun } = await p.recorded();
    assert.deepEqual([run, lastRun?.failed], [null, true]);
    p.installs("well");
    await p.start();
    assert.equal(p.log().at(-1).found, false);
  });

  it("one that is stopped while a restart installs doesn't come back", async (t) => {
    const p = await shop(t);
    await p.start();
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    p.installs("waits");
    const restarting = p.cli("restart");
    await p.installing();
    assert.equal((await p.cli("stop")).code, 0);
    const { code, err } = await restarting;
    assert.equal(code, 1);
    assert.match(err, /was stopped while it was restarting, so it wasn't started again/);
    const { run, restart } = await p.recorded();
    assert.deepEqual([run, restart], [null, undefined]);
  });

  it("one in a terminal installs there when it restarts", async (t) => {
    const p = await shop(t);
    const env = { ...process.env, PATH };
    const args = ["--no-warnings", CLI, "run", "--", ...p.server.command];
    const child = spawn(process.execPath, args, { cwd: p.tree, env, stdio: "ignore" });
    t.after(() => child.kill("SIGTERM"));
    await until("the server", async () => (await p.recorded()).run?.start !== undefined);
    rmSync(join(p.tree, "node_modules"), { recursive: true });
    const { code, out, err } = await p.cli("restart", "--wait");
    assert.deepEqual([code, err], [0, ""]);
    assert.match(out, /It goes on in the terminal it was started in\.\nReady at /);
    assert.equal(p.log().length, 2);
    const { run } = await p.recorded();
    assert.deepEqual([run?.pid, run?.background], [child.pid, false]);
  });

  it("ends with everything it started when the project is stopped", async (t) => {
    const p = await shop(t, { how: "forever" });
    const started = p.start();
    const failed = assert.rejects(started, /was stopped while its packages were installed/);
    const pids = await until("what it starts", async () => {
      const found = [...(await readOutput(p.name)).matchAll(/^started (\d+)/gm)];
      return found.length === 2 ? found.map(([, pid]) => Number(pid)) : null;
    });
    pids.push(p.log()[0].pid);
    await p.stop();
    await failed;
    for (const pid of pids) await until(`${pid} to end`, () => !isAlive(pid));
    const { run, lastRun } = await p.recorded();
    assert.equal(run, null);
    assert.notEqual(lastRun?.failed, true, "nothing went wrong");
    assert.doesNotMatch(await readOutput(p.name), /^server \d/m);

    p.installs("well");
    await p.start();
    assert.equal(p.log()[1].found, false, "half an install isn't taken for a whole one");
  });

  it("takes an install that was cut off for unfinished", async (t) => {
    const p = await shop(t, { how: "forever" });
    const failed = assert.rejects(p.start());
    const pid = await until("the install", () => p.log()[0]?.pid);
    await until("its folder", () => p.has("half"));
    const runner = (await p.recorded()).run?.pid as number;
    process.kill(runner, "SIGKILL");
    await failed;
    await p.stop();
    await until("the next one", async () => (await p.recorded()).run === null || true);
    p.installs("well");
    await p.start();
    await until("the install that was left to end", () => !isAlive(pid));
    assert.equal(p.log()[1].found, false);
  });

  it("two starts at once install once", async (t) => {
    const p = await shop(t, { how: "waits" });
    const both = Promise.allSettled([p.start(), p.start()]);
    await p.installing();
    writeFileSync(join(p.tree, "go"), "");
    const results = await both;
    assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(p.log().length, 1);
  });

  it("does the same for `portmates run`, and Ctrl-C there ends it", async (t) => {
    const p = await shop(t, { how: "forever" });
    const env = { ...process.env, PATH };
    const child = execFile(
      process.execPath,
      ["--no-warnings", CLI, "run", "--", ...p.server.command],
      { cwd: p.tree, env },
    );
    const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
    let shown = "";
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (data) => {
        shown += data;
      });
    await until("both", () => shown.match(/^started \d+/gm)?.length === 2);
    const pids = [...shown.matchAll(/^started (\d+)/gm)].map(([, pid]) => Number(pid));
    child.kill("SIGINT");
    assert.equal(await ended, 130);
    for (const pid of pids) await until(`${pid} to end`, () => !isAlive(pid));
    assert.match(shown, /was stopped while its packages were installed, so it didn't start/);
    assert.equal((await p.recorded()).run, null);
  });

  it("ends one that takes too long, and says so", async (t) => {
    const p = await shop(t, { how: "forever" });
    const checkout = await p.recorded();
    const [own] = await listProcesses(process.pid);
    const run = { pid: process.pid, startedAt: own?.startedAt ?? 0 };
    await registry.setRun(p.name, run);
    const before = process.env.PATH;
    process.env.PATH = PATH;
    t.after(() => {
      process.env.PATH = before;
    });
    const said: string[] = [];
    const result = await installPackages({
      ...{ registry, checkout, run, next: p.server, background: true, isAsked: false },
      group: own?.group ?? 0,
      stop: { first: null, received: () => new Promise(() => {}) },
      say: (message) => said.push(message),
      limitMs: 1500,
    });
    await registry.setRun(p.name, null);
    assert.equal(result, "failed");
    assert.match(said.at(-1) ?? "", /took longer than \d+ minutes\. So Portmates ended that\./);
    const pid = p.log()[0].pid;
    await until("it to end", () => !isAlive(pid));
  });
});
