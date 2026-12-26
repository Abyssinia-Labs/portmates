// A start command that launches the server and ends, instead of being the server.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { folder, freePort, isAlive, mapping, run } from "./helpers.ts";

/** A server that says on its parent's output when it listens. */
const server = (port: number | string) =>
  `require("node:net").createServer().listen(${port}, () => console.log("listening", process.pid));`;

/** Launches this detached, then goes on with `then`. */
const launching = (script: string, stdio: string, then: string) => `
  const { spawn } = require("node:child_process");
  const child = spawn(process.execPath, ["-e", ${JSON.stringify(script)}],
    { detached: true, stdio: ${stdio} });
  child.unref();
  ${then}`;
const PIPE = `["ignore", "pipe", "ignore"]`;
const onceUp = (code: number) => `child.stdout.once("data", () => process.exit(${code}));`;

describe("a command that launches a server and ends", { concurrency: true }, () => {
  it("is told apart from one that only failed, with the port and what to do", async (t) => {
    const port = await freePort();
    const project = run(t, {
      cwd: await folder(t),
      ports: [await mapping()],
      command: ["node", "-e", launching(server(port), PIPE, onceUp(1))],
      env: { PORTMATES_BACKGROUND: "1" },
    });
    assert.equal((await project.result).code, 1);
    await project.closed;
    const [before = "", explained = ""] = project.stderr.trimEnd().split("\n").slice(-2);
    assert.equal(before, "portmates: bakery ended by itself, with code 1.");
    assert.match(
      explained,
      new RegExp(
        `something it had started was listening: node \\(process \\d+\\) on port ${port}\\.`,
      ),
    );
    assert.ok(explained.includes(`\`portmates setup bakery --port ${port}\``), explained);
    assert.match(explained, /portmates start bakery -- <command>$/);
    const pid = Number(/process (\d+)/.exec(explained)?.[1]);
    assert.equal(isAlive(pid), false, "it ended with the project, as the message says");
  });

  it("on the project's own port, it is only about the command, and a crash is no launch", async (t) => {
    const launch = async (code: number) => {
      const web = await mapping();
      const project = run(t, {
        cwd: await folder(t),
        ports: [web],
        command: ["node", "-e", launching(server("process.env.PORT"), PIPE, onceUp(code))],
      });
      await project.result;
      await project.closed;
      // Whether it goes on depends on whether the run had seen it below the command.
      const pid = Number(/`kill (\d+)`/.exec(project.stderr)?.[1]);
      if (pid > 0) process.kill(pid, "SIGKILL");
      return { stderr: project.stderr, port: web.publicPort };
    };
    const [launched, crashed] = await Promise.all([launch(0), launch(1)]);
    assert.match(
      launched.stderr,
      new RegExp(`node \\(process \\d+\\) on port ${launched.port}\\.`),
    );
    assert.match(launched.stderr, /start the command that keeps running/);
    assert.doesNotMatch(launched.stderr, /portmates setup/);
    assert.doesNotMatch(crashed.stderr, /something it had started/);
  });

  it("says so too when what it left goes on, and how to stop that", async (t) => {
    const launch = async () => {
      const port = await freePort();
      const project = run(t, {
        cwd: await folder(t),
        ports: [await mapping()],
        command: ["node", "-e", launching(server(port), `"ignore"`, "process.exit(0);")],
      });
      assert.equal((await project.result).code, 0);
      await project.closed;
      const pid = Number(/Stop it with `kill (\d+)`/.exec(project.stderr)?.[1]);
      return { pid, port, project };
    };
    // On a busy Mac the run can see it below the command, and then rightly ends it too.
    let launched = await launch();
    for (let i = 0; i < 9 && !(launched.pid > 0); i++) launched = await launch();
    const { pid, port, project } = launched;
    assert.ok(pid > 0, project.stderr);
    t.after(() => process.kill(pid, "SIGKILL"));
    assert.ok(isAlive(pid));
    assert.match(
      project.stderr,
      new RegExp(`goes on: node \\(process ${pid}\\) on port ${port}\\.`),
    );
  });

  it("isn't blamed for an extra, nor when nothing listens", async (t) => {
    const port = await freePort();
    const docs = { name: "docs", command: ["node", "-e", server(port)] };
    // Ends once the extra listens.
    const waits = `const look = () => require("node:net").connect(${port}, "127.0.0.1")
      .once("connect", () => process.exit(1)).once("error", () => setTimeout(look, 20)); look();`;
    const project = run(t, {
      cwd: await folder(t),
      ports: [await mapping()],
      command: ["node", "-e", waits],
      env: { PORTMATES_BACKGROUND: "1", PORTMATES_EXTRAS: JSON.stringify([docs]) },
    });
    assert.equal((await project.result).code, 1);
    await project.closed;
    assert.match(project.stderr, /ended by itself, with code 1\.\n$/);
  });
});
