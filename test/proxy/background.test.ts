import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkout, copySources, exists, root, startRunner, useHome } from "./copies.ts";
import { ask, freePort, startApp, until } from "./helpers.ts";

const run = promisify(execFile);

type Entry = typeof import("../../src/proxy/index.ts");
let copy = "";

// The real sources with the fake registry in place: as they are, and built.
before(async () => {
  copy = realpathSync(mkdtempSync(join(tmpdir(), "portmates proxy-")));
  copySources(copy);
  symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
  writeFileSync(
    join(copy, "tsconfig.proxy.json"),
    JSON.stringify({
      extends: "./tsconfig.build.json",
      include: [],
      files: ["src/proxy/index.ts", "src/proxy/main.ts"],
    }),
  );
  await run(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.proxy.json"],
    { cwd: copy },
  );
});
after(() => rmSync(copy, { recursive: true, force: true }));

const load = (file = "src/proxy/index.ts"): Promise<Entry> =>
  import(pathToFileURL(join(copy, file)).href);

for (const file of ["src/proxy/index.ts", "dist/proxy/index.js"]) {
  test(`starts from ${file}, and follows projects`, async (t) => {
    const { ensureProxy, isOurProxy } = await load(file);
    const { home, pid, log, write } = useHome(t, copy);
    const app = await startApp(t);
    const [first, second] = [await freePort(), await freePort()];
    const runner = startRunner(t);
    const bakery = checkout("bakery", process.pid, first, app.port);
    write([bakery]);

    // The project's environment must not reach the proxy, nor its hook the port.
    process.env.NODE_OPTIONS = "--require /nowhere/port-hook.cjs";
    try {
      await ensureProxy();
    } finally {
      delete process.env.NODE_OPTIONS;
    }
    assert.equal((await ask(first, "/", { host: `bakery.localhost:${first}` })).body, "ok");
    const started = pid();
    await ensureProxy();
    assert.equal(pid(), started, "the second call finds it up");
    const status = JSON.parse(readFileSync(join(home, "proxy.lock"), "utf8"));
    const { readBuild } = await import(
      pathToFileURL(join(copy, dirname(file), `build${extname(file)}`)).href
    );
    const { version, hash, changedAt } = status;
    assert.deepEqual({ version, hash, changedAt }, readBuild(), "a newer one can tell whose it is");
    const { stdout } = await run("/bin/ps", ["-o", "ppid=", "-p", String(started)]);
    assert.equal(stdout.trim(), "1", "it is no part of whoever started it");

    write([bakery, checkout("salon", runner.pid, second, app.port)]);
    await until("the second project's port is open", () => isOurProxy(second));
    // Killed, so nothing tells the registry.
    runner.kill("SIGKILL");
    await until("its port is closed", async () => !(await isOurProxy(second)));
    assert.equal(await isOurProxy(first), true);

    assert.match(log(), /listening on \d+\n.*proxy started/);
    assert.match(log(), /salon started\n(?:.*\n)*.*salon stopped\n/);
    assert.doesNotMatch(log(), /\/projects|\/Users|\/private/);
    for (const name of ["proxy.log", "proxy.lock"]) {
      assert.equal(statSync(join(home, name)).mode & 0o777, 0o600);
    }
  });
}

test("callers at the same moment end up with one proxy", async (t) => {
  const { ensureProxy } = await load();
  const { log, write } = useHome(t, copy);
  const port = await freePort();
  write([checkout("bakery", process.pid, port, 1)]);
  await Promise.all([ensureProxy(), ensureProxy(), ensureProxy()]);
  assert.equal((await ask(port, "/health", { host: `portmates.localhost:${port}` })).status, 200);
  assert.equal(log().match(/proxy started/g)?.length, 1);
  assert.doesNotMatch(log(), /taken/);
});

test("with nothing running it still starts, and a killed one is replaced", async (t) => {
  const { ensureProxy } = await load();
  const { pid } = useHome(t, copy);
  await ensureProxy();
  const first = pid() as number;
  assert.ok(exists(first));
  process.kill(first, "SIGKILL");
  await until("it is gone", () => !exists(first));
  await ensureProxy();
  assert.notEqual(pid(), first);
  assert.ok(exists(pid() as number));
});

test("what a killed one left behind isn't the status of the next, which only starts", async (t) => {
  const { otherProxy } = await load();
  const { home } = useHome(t, copy);
  mkdirSync(home);
  const gone = spawn(process.execPath, ["-e", ""]);
  await once(gone, "exit");
  const file = join(home, "proxy.lock");
  const status = (pid?: number) =>
    writeFileSync(file, JSON.stringify({ pid, ports: [], version: "0.0.1", hash: "x" }));
  status(gone.pid);
  // As takeLock does, up to where it clears the file.
  const lock = openSync(file, constants.O_RDWR | 0x20 | constants.O_NONBLOCK);
  t.after(() => closeSync(lock));
  assert.equal(otherProxy(), null);
  status(process.pid);
  assert.equal(otherProxy()?.pid, process.pid);
});

test("says why it can't start", async (t) => {
  const { ensureProxy } = await load();
  const { home } = useHome(t, copy);
  writeFileSync(home, "a file, not a folder");
  await assert.rejects(ensureProxy(), (error: Error) => {
    assert.equal(error.name, "PortmatesError");
    assert.match(error.message, /could not start: E\w+: /);
    assert.match(error.message, /try again/);
    return true;
  });
});

test("waits after a stop for not being used, and else stops by itself after a while", async (t) => {
  const { home, log, write } = useHome(t, copy);
  const script = `
    import { runBackground } from ${JSON.stringify(pathToFileURL(join(copy, "src/proxy/background.ts")).href)};
    import { isRunning, openRegistry } from ${JSON.stringify(pathToFileURL(join(copy, "src/registry.ts")).href)};
    import { appendFileSync } from "node:fs";
    const registry = openRegistry();
    const read = () => (appendFileSync(${JSON.stringify(join(home, "reads"))}, "."), registry.read());
    await runBackground({ registry: { ...registry, read }, isRunning, idleMs: 50 });
    process.exit(7);`;
  const port = await freePort();
  const bakery = { ...checkout("bakery", process.pid, port, 1), dir: home };
  write([bakery]);
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: "ignore",
    env: { ...process.env, PORTMATES_HOME: home },
  });
  t.after(() => child.kill("SIGKILL"));
  const { isOurProxy } = await load();
  await until("it is up", () => isOurProxy(port));
  assert.equal(child.exitCode, null);
  const lastRun = { command: ["x"], cwd: "/", startedAt: 1, background: true, failed: false };
  write([{ ...bakery, run: null, lastRun: { ...lastRun, endedAt: 2, idle: true } }]);
  await until("it noticed", () => /bakery stopped/.test(log()));
  // It looks once a second, so this is long after 50 ms.
  const reads = () => readFileSync(join(home, "reads"), "utf8").length;
  const before = reads();
  await until("it has looked a few times more", () => reads() > before + 6);
  assert.equal(child.exitCode, null, "it waits for somebody to start it again");
  assert.equal(await isOurProxy(port), true);
  write([{ ...bakery, run: null, lastRun: { ...lastRun, endedAt: 2 } }]);
  const [code] = await once(child, "exit");
  assert.equal(code, 7);
  assert.equal(readFileSync(join(home, "proxy.lock"), "utf8"), "", "the lock is left empty");
});
