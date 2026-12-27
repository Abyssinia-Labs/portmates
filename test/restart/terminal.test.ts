// A project in a terminal is started again there, by its own `portmates run`.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, it, type TestContext } from "node:test";
import { openRegistry } from "../../src/registry.ts";
import { isAlive, until } from "../runner/helpers.ts";
import { realHome } from "../runner/home.ts";
import { inFolder, inTerminal } from "./helpers.ts";

const { project } = await realHome(5);

async function started(t: TestContext, wrap = (command: string[]) => command) {
  const p = inFolder(t, project(t));
  const terminal = inTerminal(t, p.dir, wrap(p.command("one")));
  const first = await p.server();
  const run = await until("what it runs", async () => {
    const run = await p.run();
    return run?.start && run;
  });
  return { ...p, terminal, first, began: run };
}

describe("restarting in a terminal", { concurrency: true }, () => {
  it("goes on there, with the same process, until Ctrl-C", async (t) => {
    const p = await started(t);
    for (const _ of [1, 2]) {
      const before = await p.server();
      const { code, out, err } = await p.portmates("restart", "--wait");
      assert.deepEqual([code, err], [0, ""]);
      assert.match(
        out,
        /^Restarted project-\d with: node .* one\nIt goes on in the terminal it was/,
      );
      assert.match(out, /\nReady at http:\/\/project-\d\.localhost:\d+\n$/);
      await p.server(before);
      assert.equal(isAlive(before), false);
    }
    const { pid, background, start } = (await p.run()) ?? {};
    assert.deepEqual([pid, background, start], [p.began.pid, false, p.began.start]);
    assert.match(p.terminal.output, /starts again, as asked for with `portmates restart`/);
    const last = await p.server();
    p.terminal.type("\u0003");
    await p.terminal.exit();
    assert.equal(await p.run(), null);
    assert.equal(isAlive(last), false);
  });

  it("gives the terminal back as the first run found it", async (t) => {
    const p = await started(t, (command) => [
      ...["/bin/sh", "-c", 'stty -g >> settings; stty -echo -icanon; exec "$@"', "sh"],
      ...command,
    ]);
    assert.equal((await p.portmates("restart", "--wait")).code, 0);
    // macOS sets a flag of its own, PENDIN, for a moment after such a change.
    const [first, second] = readFileSync(p.file("settings"), "utf8")
      .split("\n")
      .map((line) => line.replace(/lflag=2(?=\w{7}:)0*/, "lflag="));
    assert.ok(first);
    assert.equal(second, first);
  });

  it("an older version that can't is left alone, with what to do", async (t) => {
    const p = await started(t);
    const { canRestart, ...old } = p.began;
    assert.equal(canRestart, true);
    await openRegistry().setRun(p.name, old);
    const { code, out, err } = await p.portmates("restart");
    assert.deepEqual([code, out], [1, ""]);
    assert.match(err, /started there by an older version of Portmates.*Nothing was changed\./s);
    assert.equal(await p.server(), p.first);
  });

  it("Ctrl-C while it restarts means that it ends", async (t) => {
    const p = await started(t);
    const restart = await p.held(p.first);
    p.terminal.type("\u0003");
    restart.release();
    const { code, err } = await restart.ended;
    assert.equal(code, 1);
    assert.match(err, /was stopped, but didn't start again|was stopped while it was restarting/);
    await p.terminal.exit();
    assert.equal(await p.run(), null);
    assert.equal((await p.listed()).restarting, false);
  });

  it("one that ends at once says so, there and in the command", async (t) => {
    const p = await started(t);
    writeFileSync(p.file("broken"), "");
    const { code, err } = await p.portmates("restart", "--wait");
    assert.equal(code, 1);
    assert.match(err, /was started again, but ended .*\n?.*Its terminal says why/s);
    assert.notEqual(await p.terminal.exit(), 0);
    await until("the message", () => p.terminal.output.includes("Cannot find module"));
    assert.equal((await p.listed()).restarting, false);
  });
});
