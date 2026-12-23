// What a person at a terminal sees. bun --filter redraws its block of output in
// place there, and wipes what others printed below it; into a pipe it doesn't.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { PortMapping } from "../../src/types.ts";
import { fetchText, folder, mapping, runInTerminal, until } from "./helpers.ts";

/** Runs `bun --filter web dev`, with a server that logs 10 lines first and 30 when visited. */
async function workspace(t: TestContext, ports: PortMapping[], file: string, server: string) {
  const cwd = await folder(t, {
    "package.json": JSON.stringify({
      workspaces: ["web"],
      scripts: { dev: "bun --filter web dev" },
    }),
  });
  await mkdir(join(cwd, "web"));
  const runtime = file.endsWith(".ts") ? "bun" : "node";
  const scripts = { dev: `${runtime} ${file}` };
  await writeFile(join(cwd, "web/package.json"), JSON.stringify({ name: "web", scripts }));
  await writeFile(
    join(cwd, "web", file),
    `const log = (lines) => { for (let n = 1; n <= lines; n++) console.log("line " + n); };
    ${server}; log(10);`,
  );
  const terminal = runInTerminal(t, { cwd, ports, command: ["bun", "run", "dev"] });
  return {
    terminal,
    /** Has the server log, and waits until bun has redrawn its block with that. */
    async log(port: number) {
      await until("the server", () => fetchText(port));
      const block = /\[\d+ lines elided\][\s\S]*line 30\n└─ Running/;
      await until("bun to redraw", () => block.test(terminal.screen()));
    },
  };
}

const nodeServer = (port: number) =>
  `require("node:http").createServer((_, r) => { log(30); r.end("x"); }).listen(${port})`;

const count = (text: string, part: string): number => text.split(part).length - 1;

describe("in a terminal", { concurrency: true }, () => {
  it("what is known at the start stays readable while bun redraws", async (t) => {
    const port = await mapping();
    const outsider = createServer((socket) => socket.on("error", () => {}).end("no"));
    await new Promise<void>((resolve) => outsider.listen(port.publicPort, "127.0.0.1", resolve));
    t.after(() => outsider.close());

    const { terminal, log } = await workspace(t, [port], "server.cjs", nodeServer(port.publicPort));
    await log(port.privatePort);
    const [above = "", ...below] = terminal.screen().split("web dev $");
    assert.ok(below.length > 0, terminal.screen());
    assert.equal(count(above, "portmates open bakery"), 1, terminal.screen());
    assert.equal(count(above, `port ${port.publicPort} is in use by`), 1, terminal.screen());
    await terminal.interrupt();
    assert.equal(count(terminal.output, "is in use by"), 1, "seen, so not repeated");
    assert.equal(count(terminal.output, "portmates open bakery"), 1);
  });

  it("a later warning that bun wiped is there again after the end", async (t) => {
    const port = await mapping();
    const { terminal, log } = await workspace(
      t,
      [port],
      "server.ts",
      `Bun.serve({ port: ${port.publicPort}, fetch() { log(30); return new Response("x"); } })`,
    );
    await until("the warning", () => terminal.output.includes(`Put {${port.publicPort}} where`));
    await log(port.publicPort);
    // Bun wipes as many lines as its block had. If it stops doing that, repeating is pointless.
    assert.equal(count(terminal.screen(), "using port"), 0, terminal.screen());

    await terminal.interrupt();
    const [, after = ""] = terminal.screen().split("While bakery was running:");
    assert.equal(count(after, `bakery is using port ${port.publicPort} itself`), 1);
    assert.equal(count(after, `Put {${port.publicPort}} where its port goes`), 1);
    assert.equal(count(terminal.output, `Put {${port.publicPort}}`), 2, "once live, once after");
  });

  it("prompts work, Ctrl-C arrives once, and nothing is repeated without a warning", async (t) => {
    const script = `
      let count = 0;
      process.on("SIGINT", () => { count += 1; setTimeout(() => process.exit(40 + count), 300); });
      process.stdin.once("data", (data) => console.log("typed " + data));
      const { stdin, stdout, stderr } = process;
      console.log("terminal " + (stdin.isTTY && stdout.isTTY && stderr.isTTY));`;
    const command = ["node", "-e", script];
    const terminal = runInTerminal(t, { cwd: await folder(t), ports: [await mapping()], command });
    await until("the terminal", () => terminal.output.includes("terminal true"));
    terminal.type("hello\r");
    await until("the typed text", () => terminal.output.includes("typed hello"));
    await terminal.interrupt();
    assert.match(terminal.output, /^code 41/m);
    assert.doesNotMatch(terminal.output, /While bakery/);
  });
});
