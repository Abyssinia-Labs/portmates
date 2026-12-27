// `portmates restart` for projects in the background, with the real command line and proxy.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { describe, it, type TestContext } from "node:test";
import { openRegistry } from "../../src/registry.ts";
import { isAlive, until } from "../runner/helpers.ts";
import { realHome } from "../runner/home.ts";
import { inFolder } from "./helpers.ts";

const { project } = await realHome(9);
const PAGE = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

/** Started with a command of its own, although its package.json has another. */
async function started(t: TestContext) {
  const p = inFolder(t, project(t));
  writeFileSync(p.file("package.json"), JSON.stringify({ scripts: { dev: "exit 7" } }));
  const { code, err } = await p.portmates("start", "--wait", "--", ...p.command("one"));
  assert.equal(code, 0, err);
  return { ...p, first: await p.server() };
}

describe("restarting in the background", { concurrency: true }, () => {
  it("repeats the run with what ran alongside, and keeps what was chosen", async (t) => {
    const p = inFolder(t, project(t));
    const registry = openRegistry();
    const script = 'console.log("beside " + process.pid); setInterval(() => {}, 1000)';
    const extras = [{ name: "beside", command: ["node", "-e", script] }];
    await registry.setSetup(p.name, { extras });
    assert.equal((await p.portmates("start", "--wait", "--", ...p.command("one"))).code, 0);
    const [first, beside] = [await p.server(), await p.number("beside │ beside")];
    await registry.setDefault(p.name);
    await registry.setKeepOn(p.name, true);
    // From here on a plain start would do something else.
    await registry.setSetup(p.name, { start: { command: ["false"], cwd: p.dir }, extras: [] });
    const before = await p.recorded();

    const { code, out, err } = await p.portmates("restart", "--wait");
    assert.deepEqual([code, err], [0, ""]);
    const url = `http://${p.name}.localhost:${p.publicPort}`;
    const [said, ready] = out.trimEnd().split("\n");
    assert.match(said ?? "", new RegExp(`^Restarted ${p.name} with: node .*server\\.cjs.* one`));
    assert.match(said ?? "", /beside/);
    assert.equal(ready, `Ready at ${url}`);

    const second = await p.server(first);
    assert.ok(isAlive(second));
    assert.deepEqual([isAlive(first), isAlive(beside)], [false, false]);
    await until("the other one", async () => (await p.run())?.extras?.[0]?.state !== "failed");
    const { run, setup, keepOn, ports } = await p.recorded();
    assert.deepEqual(run?.start, before.run?.start);
    assert.equal(run?.background, true);
    assert.deepEqual([setup, keepOn, ports], [before.setup, true, before.ports]);
    const state = await registry.read();
    const { port, name } = state.plainLocalhost?.find(({ name }) => name === p.name) ?? {};
    assert.deepEqual([port, name], [p.publicPort, p.name]);
  });

  it("one that doesn't run is only started, and the output says so", async (t) => {
    const p = await started(t);
    await p.portmates("stop");
    const { code, out } = await p.portmates("restart", "--wait");
    assert.equal(code, 0);
    assert.match(out, new RegExp(`^${p.name} wasn't running, so it was only started, with: node`));
    assert.match(out, /See what it prints with `portmates output/);
    await p.server(p.first);
  });

  it("while it restarts, its address waits, and nothing else can come between", async (t) => {
    const p = await started(t);
    const restart = await p.held(p.first, "--wait");
    const { state, restarting } = await p.listed();
    assert.deepEqual([state, restarting], ["starting", true]);
    // Any other stop is noted, and gives up the ports.
    assert.equal((await p.run())?.stop, undefined);
    const page = await p.ask("/items?code=secret-9", PAGE);
    assert.equal(page.status, 503);
    assert.match(page.body, new RegExp(`<h1>${p.name} is restarting</h1>`));
    assert.doesNotMatch(page.body, /secret-9/);
    const waiting = p.ask("/save", {}, "POST", "hello");

    const again = await p.portmates("restart");
    assert.deepEqual([again.code, again.err], [1, `${p.name} is restarting already.\n`]);
    const start = await p.portmates("start");
    assert.equal(start.code, 0);
    assert.match(start.out, /is restarting, so there is nothing to start\./);
    const forget = await p.portmates("forget", p.name, "--yes");
    assert.equal(forget.code, 1);

    restart.release();
    assert.equal((await restart.ended).code, 0);
    const second = await p.server(p.first);
    const { status, body } = await waiting;
    assert.deepEqual([status, body], [200, `one ${second} POST hello`]);
    assert.equal((await p.listed()).restarting, false);
  });

  it("several at once end with one copy", async (t) => {
    const p = await started(t);
    const all = await Promise.all(Array.from({ length: 4 }, () => p.portmates("restart")));
    assert.ok(all.some(({ code }) => code === 0));
    for (const { code, err } of all) {
      if (code !== 0) assert.match(err, /is restarting already|only just starting/);
    }
    const last = await p.server(p.first);
    const pids = readFileSync(p.file("asked"), "utf8").trim().split("\n").map(Number);
    assert.deepEqual(pids.filter(isAlive), []);
    assert.ok(!pids.includes(last));
  });

  it("a stop while it restarts wins", async (t) => {
    const p = await started(t);
    const restart = await p.held(p.first);
    const stop = p.start("stop");
    await until("the stop", async () => (await p.recorded()).restart === undefined);
    restart.release();
    const [stopped, restarted] = await Promise.all([stop.ended, restart.ended]);
    assert.equal(stopped.code, 0, stopped.err);
    assert.equal(restarted.code, 1);
    assert.match(restarted.err, /was stopped while it was restarting, so it wasn't started again/);
    const { run, lastRun } = await p.recorded();
    assert.deepEqual([run, lastRun?.resume], [null, undefined]);
    await p.gone(p.first);
    assert.equal((await p.listed()).state, "stopped");
  });

  it("one that is cut off leaves a stopped project, which starts as usual", async (t) => {
    const p = await started(t);
    const restart = await p.held(p.first);
    restart.child.kill("SIGKILL");
    await restart.ended;
    restart.release();
    await until("the end of the run", async () => (await p.run()) === null);
    const { state, restarting } = await p.listed();
    assert.deepEqual([state, restarting], ["stopped", false]);
    assert.equal((await p.recorded()).lastRun?.resume, true);
    const page = await p.ask("/", PAGE);
    assert.doesNotMatch(page.body, /is restarting/);
    assert.equal((await p.portmates("start", "--wait", "--", ...p.command("two"))).code, 0);
    await p.server(p.first);
  });

  it("one that doesn't come back says why, and so does its page", async (t) => {
    const p = await started(t);
    writeFileSync(p.file("broken"), "");
    const { code, err } = await p.portmates("restart", "--wait");
    assert.equal(code, 1);
    assert.equal(
      err,
      `${p.name} was started again, but ended before it was ready.\nThe last it printed:\n` +
        '  error: Cannot find module "./routes/boards"\n' +
        "Fix that, then run `portmates start --wait`.\n",
    );
    const { state, restarting } = await p.listed();
    assert.deepEqual([state, restarting], ["failed", false]);
    const page = await p.ask("/", PAGE);
    assert.match(page.body, new RegExp(`<h1>${p.name} didn’t start</h1>`));
    rmSync(p.file("broken"));
    assert.equal((await p.portmates("start", "--wait")).code, 0, "the advice works");
    await p.server(p.first);
  });

  it("one that can't be started again goes on as it is", async (t) => {
    const p = await started(t);
    // The braces name a port that the project doesn't have any more.
    const run = await p.run();
    const start = { command: [...p.command("one"), "{9999}"], cwd: p.dir };
    assert.ok(run);
    await openRegistry().setRun(p.name, { ...run, start });
    const { code, err } = await p.portmates("restart");
    assert.equal(code, 1);
    assert.match(err, /goes on as it is, because it couldn't be started again now\./);
    assert.equal(await p.server(), p.first);
    assert.equal((await p.recorded()).restart, undefined);
  });
});
