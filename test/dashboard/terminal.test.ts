// The dashboard in a real terminal: what it does to it, and every way out.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { until } from "./helpers.ts";

const app = fileURLToPath(new URL("./fixtures/app.ts", import.meta.url));

/** Starts it from a shell in a new terminal, which says afterwards how it left that. */
function start(t: TestContext, how = "") {
  // The same way as test/runner/helpers.ts. The shell tells the pid first, for signals.
  const shell = `stty rows 24 cols 100; before=$(stty -g)
    sh -c 'echo "pid $$ "; exec "$@"' sh "$@"
    echo "exit $?"; [ "$before" = "$(stty -g)" ] && echo same || echo different`;
  const child = spawn("/bin/sh", [
    "-c",
    `cat | /usr/bin/script -q /dev/null /bin/sh -c "$0" sh "$@"`,
    shell,
    process.execPath,
    "--no-warnings",
    app,
    how,
  ]);
  const ended = new Promise((resolve) => child.once("exit", resolve));
  const terminal = {
    output: "",
    text: () => terminal.output,
    type: (text: string) => child.stdin.write(text),
    shows: (pattern: RegExp) =>
      until(String(pattern), () => pattern.test(terminal.output), terminal),
    pid: () => Number(/pid (\d+)/.exec(terminal.output)?.[1]),
    /** What was written after the terminal was given back. */
    async after(): Promise<string> {
      await terminal.shows(/^(same|different)\r?\n/m);
      // Read before the input ends, because the terminal shows that as ^D.
      const parts = terminal.output.split("\x1b[?1049l");
      child.stdin.end();
      await ended;
      assert.equal(parts.length, 2, "left the alternate screen once");
      assert.ok(parts[0]?.endsWith("\x1b[?2004l\x1b[?7h\x1b[?25h"), "and the rest before that");
      return (parts[1] ?? "").replaceAll("\r", "");
    },
  };
  child.stdout.setEncoding("utf8").on("data", (data) => {
    terminal.output += data;
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    // The second one is for when an action is still going.
    terminal.type("\x03");
    await until("the way out", () => terminal.output.includes("\x1b[?1049l"), terminal);
    terminal.type("\x03");
    child.stdin.end();
    await ended;
  });
  return terminal;
}

describe("in a real terminal", { concurrency: 4 }, () => {
  /** Confirms a stop, and quits while it is going. */
  async function quitWhileStopping(t: TestContext, how: string) {
    const terminal = start(t, how);
    await terminal.shows(/2h 13m/);
    terminal.type("x");
    await terminal.shows(/everything it started\?/);
    terminal.type("y");
    await terminal.shows(/Stopping/);
    terminal.type("q");
    return terminal;
  }

  it("q gives everything back", async (t) => {
    const terminal = start(t);
    await terminal.shows(/2h 13m/);
    terminal.type("q");
    assert.equal(await terminal.after(), "code 0\nexit 0\nsame\n");
  });

  it("q while something is stopping finishes that first", async (t) => {
    const terminal = await quitWhileStopping(t, "slow");
    assert.equal(await terminal.after(), "Stopping accounting…\ncode 0\nexit 0\nsame\n");
  });

  it("a stop that fails after q says why", async (t) => {
    const terminal = await quitWhileStopping(t, "failing");
    assert.equal(
      await terminal.after(),
      "Stopping accounting…\naccounting hasn't ended.\nTry again.\ncode 1\nexit 1\nsame\n",
    );
  });

  it("ctrl-c doesn't wait for it", async (t) => {
    const terminal = await quitWhileStopping(t, "endless");
    await terminal.shows(/Stopping accounting…\r\n/);
    terminal.type("\x03");
    assert.match(await terminal.after(), /accounting…\n(\^C)?code 130\nexit 130\nsame\n$/);
  });

  it("a signal doesn't wait for a stop either", async (t) => {
    const terminal = start(t, "endless");
    await terminal.shows(/2h 13m/);
    terminal.type("x");
    await terminal.shows(/everything it started\?/);
    terminal.type("y");
    await terminal.shows(/Stopping/);
    process.kill(terminal.pid(), "SIGTERM");
    assert.equal(await terminal.after(), "code 143\nexit 143\nsame\n");
  });

  it("ctrl-c is a key and not a signal", async (t) => {
    const terminal = start(t);
    await terminal.shows(/2h 13m/);
    terminal.type("\x03");
    assert.equal(await terminal.after(), "code 0\nexit 0\nsame\n");
  });

  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    it(signal, async (t) => {
      const terminal = start(t);
      await terminal.shows(/2h 13m/);
      process.kill(terminal.pid(), signal);
      assert.equal(await terminal.after(), `code ${code}\nexit ${code}\nsame\n`);
    });
  }

  for (const how of ["crash", "reject"]) {
    it(`a ${how === "crash" ? "crash" : "forgotten rejection"} is readable afterwards`, async (t) => {
      const terminal = start(t, how);
      await terminal.shows(/2h 13m/);
      terminal.type("\r");
      assert.match(await terminal.after(), /crashed[\s\S]*exit 1\nsame\n$/);
    });
  }

  it("somebody else ending the process", async (t) => {
    const terminal = start(t, "exit");
    await terminal.shows(/2h 13m/);
    terminal.type("\r");
    assert.equal(await terminal.after(), "exit 7\nsame\n");
  });
});
