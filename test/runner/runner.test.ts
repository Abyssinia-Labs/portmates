import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmod, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hookDir } from "../../src/paths.ts";
import { atMostEvery, keepHook } from "../../src/runner.ts";
import { tempFolder } from "../registry/helpers.ts";
import {
  fetchText,
  fixture,
  folder,
  freePort,
  isAlive,
  mapping,
  privateRangePort,
  run,
  until,
} from "./helpers.ts";

const SERVER = fixture("server.cjs");
const root = fileURLToPath(new URL("../..", import.meta.url));

/** A project whose "dev" script starts a server: portmates > bun > node. */
const bunProject = (t: TestContext, script: string) =>
  folder(t, { "package.json": JSON.stringify({ scripts: { dev: script } }) });

test("two projects use the same public port at once, through bun run", async (t) => {
  const [first, second] = [await mapping(), await mapping()];
  second.publicPort = first.publicPort;
  const start = async (name: string, port: typeof first) =>
    run(t, {
      name,
      cwd: await bunProject(t, `node "${SERVER}" ${port.publicPort} ${name}`),
      ports: [port],
      command: ["bun", "run", "dev"],
    });
  const bakery = await start("bakery", first);
  const salon = await start("salon", second);

  const server = await bakery.number("bakery");
  await salon.number("salon");
  assert.equal(await fetchText(first.privatePort), "bakery");
  assert.equal(await fetchText(second.privatePort), "salon");

  assert.ok(bakery.runs.length > 0 && bakery.runs.every((run) => run?.pid === bakery.child.pid));
  bakery.child.kill("SIGINT");
  await bakery.result;
  assert.equal(bakery.runs.at(-1), null);
  assert.ok(!isAlive(server));
  assert.equal(await fetchText(second.privatePort), "salon", "the other project keeps running");
});

test("sets the environment and fills in placeholders", async (t) => {
  const dir = await folder(t, { "extra.cjs": "globalThis.extra = true;" });
  const ports = [await mapping("web"), await mapping("admin")];
  const [web, admin] = ports as [(typeof ports)[0], (typeof ports)[0]];
  const script = `console.log(JSON.stringify({
    args: process.argv.slice(1), port: process.env.PORT,
    ports: process.env.PORTMATES_PORTS, extra: globalThis.extra, cwd: process.cwd() }))`;
  const project = run(t, {
    cwd: dir,
    ports,
    command: [
      "node",
      "-e",
      script,
      "--",
      `--port={${admin.publicPort}}`,
      `{${web.publicPort}}`,
      "{12}",
    ],
    env: { NODE_OPTIONS: `--require "${join(dir, "extra.cjs")}"` },
  });
  assert.equal((await project.result).code, 0);
  await project.closed;
  assert.deepEqual(JSON.parse(project.stdout), {
    args: [`--port=${admin.privatePort}`, String(web.privatePort), "{12}"],
    port: String(web.privatePort),
    ports: `${web.publicPort}:${web.privatePort},${admin.publicPort}:${admin.privatePort}`,
    extra: true,
    cwd: dir,
  });
});

test("passes the exit code on, with signals as 128 + n", async (t) => {
  const settings = { cwd: await folder(t), ports: [await mapping()] };
  const failing = run(t, { ...settings, command: ["node", "-e", "process.exit(7)"] });
  const killed = run(t, { ...settings, command: ["sh", "-c", "kill -KILL $$"] });
  assert.equal((await failing.result).code, 7);
  assert.equal((await killed.result).code, 137);
  assert.equal(failing.runs.at(-1), null);
});

test("records how it was started once it has, and how it ended", async (t) => {
  const cwd = await folder(t);
  const ports = [await mapping()];
  const placeholder = `{${ports[0]?.publicPort}}`;
  const attempt = async (script: string, background = true, signal = "SIGTERM") => {
    const command = ["node", "-e", script, placeholder];
    const env = background ? { PORTMATES_BACKGROUND: "1" } : {};
    const project = run(t, { cwd, ports, command, env });
    if (script.includes("up")) {
      await project.number("up");
      project.child.kill(signal as NodeJS.Signals);
    }
    const { code } = await project.result;
    const started = project.runs.find((record) => record?.start);
    assert.deepEqual(started?.start, { command, cwd });
    assert.equal(started?.background, background);
    assert.equal(project.runs.at(-1), null);
    const { failed = false, interrupted } = project.ending;
    return [code, failed, interrupted];
  };
  const waits = "console.log('up 1'); setInterval(() => {}, 1000)";
  assert.deepEqual(
    await Promise.all([
      attempt("process.exit(3)"),
      attempt("process.exit(0)"),
      attempt(waits),
      attempt(`process.on("SIGTERM", () => process.exit(1)); ${waits}`),
      attempt("process.kill(process.pid, 'SIGTERM')"),
      attempt("process.abort()"),
      attempt("process.exit(3)", false),
      attempt(waits, true, "SIGINT"),
      attempt(waits, true, "SIGHUP"),
      attempt(waits, false, "SIGHUP"),
    ]),
    [
      [3, true, false],
      [0, false, false],
      [143, false, true],
      [1, false, true],
      // As when the Mac shuts down, and the command gets its signal first.
      [143, false, true],
      [134, true, false],
      [3, false, false],
      [130, false, false],
      [129, false, true],
      [129, false, true],
    ],
  );

  const command = ["no-such-tool"];
  const typo = run(t, { cwd, ports, command, env: { PORTMATES_BACKGROUND: "1" } });
  assert.match((await typo.result).error ?? "", /Couldn't find the command/);
  assert.equal(typo.ending.failed, true);
  assert.ok(
    typo.runs.every((record) => !record?.start),
    "a typing mistake isn't remembered",
  );
});

test("refuses a second run of the same checkout", async (t) => {
  const settings = {
    cwd: await folder(t),
    ports: [await mapping()],
    command: ["node", "-e", "console.log('ran')"],
  };
  const second = run(t, { ...settings, recorded: { pid: process.pid, startedAt: Date.now() } });
  assert.match(
    (await second.result).error ?? "",
    new RegExp(`PortmatesError: bakery is already running \\(process ${process.pid}\\)`),
  );
  await second.closed;
  assert.equal(second.stdout, "");
  assert.deepEqual(second.runs, [], "the first run's record is left alone");

  // A record whose process died doesn't count.
  const ended = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolve) => ended.once("exit", resolve));
  const after = run(t, {
    ...settings,
    recorded: { pid: ended.pid as number, startedAt: Date.now() },
  });
  assert.equal((await after.result).code, 0);
});

test("two runs started at the same moment: one gets the checkout", async (t) => {
  const home = await folder(t);
  const publicPort = await freePort();
  const config = JSON.stringify({ apps: { web: { port: publicPort } } });
  const cwd = await folder(t, { "portmates.json": config });
  // Registered before with a port of this test's own: a new one could be in use a moment later.
  const ports = [{ app: "web", publicPort, privatePort: await privateRangePort() }];
  const checkouts = [{ name: "bakery", dir: cwd, ports, run: null }];
  const state = { version: 1, checkouts, defaultName: null };
  await writeFile(join(home, "registry.json"), JSON.stringify(state));
  const start = () =>
    run(t, {
      cwd,
      ports: [],
      realRegistry: true,
      env: { PORTMATES_HOME: home },
      command: ["node", "-e", "console.log('up ' + process.pid); setInterval(() => {}, 1000)"],
    });
  const both = [start(), start()];
  // Both have seen that nothing runs before either goes on to record its run.
  await until("both to have read the registry", () => both.every((project) => project.hasRead));
  for (const project of both) project.child.send("go on");

  const loser = await Promise.race(
    both.map((project) => project.result.then(({ error }) => ({ project, error }))),
  );
  const winner = both.find((project) => project !== loser.project) as (typeof both)[0];
  const pid = winner.child.pid;
  assert.match(loser.error ?? "", new RegExp(`already running \\(process ${pid}\\)`));
  await winner.number("up");
  await loser.project.closed;
  assert.equal(loser.project.stdout, "");
  const recorded = async () =>
    JSON.parse(await readFile(join(home, "registry.json"), "utf8")).checkouts[0].run;
  assert.equal((await recorded()).pid, pid, "the loser leaves the winner's record alone");
  winner.child.kill("SIGINT");
  await winner.result;
  assert.equal(await recorded(), null);
});

test("refuses to start when a private port is in use, and names the program", async (t) => {
  const ports = [await mapping("web"), await mapping("admin")];
  const taken = ports[1]?.privatePort as number;
  const outsider = createServer();
  await new Promise<void>((resolve) => outsider.listen(taken, "127.0.0.1", resolve));
  t.after(() => outsider.close());
  const command = ["node", "-e", "console.log('ran')"];
  const project = run(t, { cwd: await folder(t), ports, command });
  const { error } = await project.result;
  assert.match(error ?? "", new RegExp(`PortmatesError: Port ${taken}, which bakery needs`));
  assert.match(error ?? "", new RegExp(`in use by \\S+ \\(process ${process.pid}\\)`));
  assert.match(error ?? "", new RegExp(`kill ${process.pid}`));
  await project.closed;
  assert.equal(project.stdout, "");
  assert.equal(project.runs.at(-1), null);
});

test("a server that listens on PORT at localhost is where Portmates looks", async (t) => {
  const port = await mapping();
  const script = `require("http").createServer((_, r) => r.end("mine"))
    .listen(process.env.PORT, "localhost")`;
  const command = ["node", "-e", script];
  run(t, { cwd: await folder(t), ports: [port], command });
  const text = await until("the server", () => fetchText(port.privatePort));
  assert.equal(text, "mine");
});

test("explains a command that can't be started", async (t) => {
  const cwd = await folder(t, { "not-executable": "" });
  const ports = [await mapping()];
  const errorOf = async (command: string[], dir = cwd) => {
    const project = run(t, { cwd: dir, ports, command });
    const { error } = await project.result;
    assert.ok(project.runs.length === 0 || project.runs.at(-1) === null);
    return error;
  };
  assert.match(
    (await errorOf(["no-such-tool", "dev"])) ?? "",
    /PortmatesError: Couldn't find the command "no-such-tool"\. .* it is installed\.$/,
  );
  for (const [lockfile, advice] of [
    [null, "npx"],
    ["package-lock.json", "npx"],
    ["bun.lock", "bunx"],
    ["pnpm-lock.yaml", "pnpm exec"],
    ["yarn.lock", "yarn"],
  ] as const) {
    const files = { "package.json": "{}", ...(lockfile && { [lockfile]: "" }) };
    const error = (await errorOf(["no-such-tool"], await folder(t, files))) ?? "";
    assert.ok(error.endsWith(`, like: portmates run -- ${advice} no-such-tool`), error);
  }
  assert.match((await errorOf(["bun run dev"])) ?? "", /Leave out the quotes/);
  assert.match((await errorOf(["./not-executable"])) ?? "", /PortmatesError: Not allowed to run/);
  assert.match((await errorOf([])) ?? "", /PortmatesError: There is no command to run/);
  assert.match(
    (await errorOf(["node"], join(cwd, "missing"))) ?? "",
    /PortmatesError: Can't run in .*no such folder/,
  );
});

test("works from the build, in a folder with a space in its name", async (t) => {
  const dir = await folder(t, { "package.json": JSON.stringify({ type: "module" }) });
  const outDir = join(dir, "dist");
  const tsc = join(root, "node_modules/.bin/tsc");
  await promisify(execFile)(tsc, ["-p", join(root, "tsconfig.build.json"), "--outDir", outDir]);
  await cp(join(root, "src/hook/port-hook.cjs"), join(outDir, "hook/port-hook.cjs"));

  const port = await mapping();
  run(t, {
    cwd: await bunProject(t, `node "${SERVER}" ${port.publicPort} built`),
    ports: [port],
    command: ["bun", "run", "dev"],
    runner: join(outDir, "runner.js"),
  });
  const text = await until("the server", () => fetchText(port.privatePort));
  assert.equal(text, "built");
});

test("a project can go on starting Node programs when Portmates' files are gone", async (t) => {
  const dir = await folder(t, { "package.json": JSON.stringify({ type: "module" }) });
  await cp(join(root, "src"), join(dir, "src"), { recursive: true });
  const port = await mapping();
  // As a framework does that starts a worker for each request, or again after a change.
  const script = `const { spawnSync } = require("node:child_process");
    require("node:http").createServer((_, response) => {
      const { status, stderr } = spawnSync(process.execPath, ["-e", "process.exit(7)"]);
      response.end(status + " " + stderr);
    }).listen(${port.publicPort});`;
  run(t, {
    cwd: dir,
    ports: [port],
    command: ["node", "-e", script],
    runner: join(dir, "src/runner.ts"),
  });
  assert.equal(await until("the server", () => fetchText(port.privatePort)), "7 ");
  await rm(join(dir, "src"), { recursive: true });
  assert.equal(await fetchText(port.privatePort), "7 ");
});

test("keeps one copy of the hook, and puts a damaged one right", async (t) => {
  tempFolder(t);
  const hook = await readFile(join(root, "src/hook/port-hook.cjs"), "utf8");
  const file = await keepHook();
  assert.ok(file.startsWith(hookDir()), file);
  assert.equal(await readFile(file, "utf8"), hook);
  await writeFile(file, "damaged");
  assert.deepEqual(await Promise.all([keepHook(), keepHook()]), [file, file]);
  assert.equal(await readFile(file, "utf8"), hook);
  assert.equal((await readdir(hookDir())).length, 1);

  // Without one, the program's own still does.
  await rm(file);
  await chmod(hookDir(), 0o500);
  const own = await keepHook().finally(() => chmod(hookDir(), 0o700));
  assert.equal(own, join(root, "src/hook/port-hook.cjs"));
});

test("notes use at once, then once for each pause in which there was more", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const note = atMostEvery(1_000, () => {
    calls += 1;
  });
  for (let n = 0; n < 100; n++) note();
  assert.equal(calls, 1);
  t.mock.timers.tick(1_000);
  assert.equal(calls, 2);
  t.mock.timers.tick(5_000);
  assert.equal(calls, 2);
  note();
  assert.equal(calls, 3);
});
