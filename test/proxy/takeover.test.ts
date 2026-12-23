// An updated Portmates replaces the proxy of an older one, while projects go on.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkout, copySources, exists, startRunner, useHome } from "./copies.ts";
import { ask, freePort, startApp, until } from "./helpers.ts";

let copies = "";

// Two builds of the same version, as during development.
before(() => {
  copies = realpathSync(mkdtempSync(join(tmpdir(), "portmates builds-")));
  for (const build of ["old", "new"]) copySources(join(copies, build));
  const changed = join(copies, "new/src/paths.ts");
  appendFileSync(changed, "// Changed.\n");
  const later = new Date(Date.now() + 60_000);
  utimesSync(changed, later, later);
});
after(() => rmSync(copies, { recursive: true, force: true }));

const urlOf = (build: "old" | "new", file: string): string =>
  pathToFileURL(join(copies, build, "src/proxy", file)).href;
const load = (build: "old" | "new"): Promise<typeof import("../../src/proxy/index.ts")> =>
  import(urlOf(build, "index.ts"));

/** Holds the lock like a proxy that listens nowhere, with this in its status. */
async function hold(t: TestContext, home: string, status: object, onTerm = "process.exit()") {
  const script = `
    import { mkdirSync } from "node:fs";
    import { takeLock } from ${JSON.stringify(urlOf("old", "lock.ts"))};
    mkdirSync(process.env.PORTMATES_HOME, { recursive: true });
    process.on("SIGTERM", () => { ${onTerm} });
    takeLock().write({ pid: process.pid, ports: [], ...${JSON.stringify(status)} });
    console.log("held");
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], {
    env: { ...process.env, PORTMATES_HOME: home },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  const ended = once(child, "exit");
  await once(child.stdout, "data");
  return { child, ended };
}

test("a newer build takes over while projects run, and an older one never does", async (t) => {
  const [old, recent] = [await load("old"), await load("new")];
  const { pid, log, write } = useHome(t, copies);
  const app = await startApp(t);
  const port = await freePort();
  write([checkout("bakery", process.pid, port, app.port)]);
  const answer = async () => (await ask(port, "/", { host: `bakery.localhost:${port}` })).body;

  await old.ensureProxy();
  const first = pid() as number;
  assert.equal(await answer(), "ok");
  assert.equal(old.otherProxy(), null);
  const { version } = recent.otherProxy() ?? {};
  assert.deepEqual(recent.otherProxy(), { pid: first, version, older: true });

  await recent.ensureProxy();
  const second = pid() as number;
  assert.notEqual(second, first);
  assert.equal(await answer(), "ok", "it answers as soon as ensureProxy is done");
  await until("the old one has ended", () => !exists(first));
  assert.match(log(), new RegExp(`asked the older proxy \\(pid ${first}\\) to end`));

  await old.ensureProxy();
  await recent.ensureProxy();
  assert.equal(pid(), second, "nobody replaces it now");
  assert.deepEqual(old.otherProxy(), { pid: second, version, older: false });
  assert.equal(recent.otherProxy(), null);
  assert.equal(await answer(), "ok");
  assert.equal(log().match(/proxy started/g)?.length, 2);
});

test("callers at the same moment replace it by one proxy", async (t) => {
  const [old, recent] = [await load("old"), await load("new")];
  const { pid, log, write } = useHome(t, copies);
  const port = await freePort();
  write([checkout("bakery", process.pid, port, 1)]);
  await old.ensureProxy();
  const first = pid();
  await Promise.all([recent, old, recent, recent].map((build) => build.ensureProxy()));
  assert.notEqual(pid(), first);
  assert.equal(await recent.isOurProxy(port), true);
  assert.equal(recent.otherProxy(), null);
  assert.equal(log().match(/proxy started/g)?.length, 2);
});

for (const [which, status] of [
  ["a version", {}],
  ["a build", { version: "0.0.0" }],
] as const) {
  test(`a proxy from before ${which} was kept is replaced too`, async (t) => {
    const { ensureProxy } = await load("new");
    const { home, pid } = useHome(t, copies);
    const { child, ended } = await hold(t, home, status);
    await ensureProxy();
    assert.notEqual(pid(), child.pid);
    assert.deepEqual(await ended, [0, null], "asked to end, not forced");
  });
}

test("one that doesn't end when asked is forced", async (t) => {
  const { home } = useHome(t, copies);
  const { ended } = await hold(t, home, {}, "");
  const { takeOver } = await import(urlOf("new", "takeover.ts"));
  const log: string[] = [];
  const ours = { version: "0.0.0", hash: "a", changedAt: 1 };
  const lock = await takeOver(ours, (message: string) => log.push(message), 20);
  t.after(() => lock?.release());
  assert.ok(lock);
  assert.deepEqual(await ended, [null, "SIGKILL"]);
  assert.deepEqual(
    log.map((line) => line.split(" ")[0]),
    ["asked", "forced"],
  );
});

test("a process that doesn't hold the lock is never ended, and the proxy goes on", async (t) => {
  const { ensureProxy } = await load("new");
  const { home, pid, log } = useHome(t, copies);
  const bystander = startRunner(t);
  const { child } = await hold(t, home, { pid: bystander.pid });
  await ensureProxy();
  assert.ok(exists(bystander.pid));
  assert.equal(child.exitCode, null);
  assert.equal(pid(), bystander.pid, "the lock is as it was");
  assert.match(readFileSync(join(home, "proxy.log"), "utf8"), /was kept/);
  assert.doesNotMatch(log(), /proxy started/);
});
