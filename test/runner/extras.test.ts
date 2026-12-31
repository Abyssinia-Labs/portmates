// Commands that start and stop with a project, mostly with the real command line and registry.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { readOutput, startInBackground, withoutMarks } from "../../src/background.ts";
import { LabelledLines } from "../../src/extras.ts";
import { outputFile, registryFile } from "../../src/paths.ts";
import { listProcesses } from "../../src/processes.ts";
import { startOf } from "../../src/registry.ts";
import type { Extra, LastRun, StartCommand } from "../../src/types.ts";
import { fetchText, fixture, folder, isAlive, mapping, run, until } from "./helpers.ts";
import { realHome } from "./home.ts";

const SERVER = fixture("server.cjs");
const WAITS = "setInterval(() => {}, 1000);";
const { project } = await realHome(12);

/** Processes of this run that are still there. */
const left = async (runner: number, pids: number[] = []) =>
  (await listProcesses()).filter(
    ({ pid, group, zombie }) => !zombie && (group === runner || pids.includes(pid)),
  );

describe("extras", { concurrency: true }, () => {
  it("run beside the project, and stopping leaves nothing of them", async (t) => {
    const p = project(t);
    const sub = join(p.dir, "sub");
    await mkdir(sub);
    const node = `node "${SERVER}" 0`;
    const extras: Extra[] = [
      // The shell in parentheses exits at once and leaves its server an orphan.
      { name: "tree", command: ["sh", "-c", `(${node} orphan &); ${node} below; true`] },
      {
        name: "stubborn",
        command: [
          "node",
          "-e",
          `process.on("SIGTERM", () => {}); console.log(process.pid);${WAITS}`,
        ],
      },
      {
        name: "looks",
        command: [
          "node",
          "-e",
          `const { PORT, NODE_OPTIONS } = process.env;
          const own = Object.keys(process.env).filter((key) => /^PORTMATES_/.test(key));
          process.stdin.on("end", () => console.log("stdin ended")).resume();
          console.log([process.cwd(), PORT, /port-hook/.test(NODE_OPTIONS), own].join(" "));${WAITS}`,
        ],
      },
    ];
    await startInBackground(p.checkout, { ...p.server, cwd: sub, extras });
    const running = await p.recorded();
    assert.deepEqual(running.run?.start, { ...p.server, cwd: sub, extras });
    assert.deepEqual(
      running.run?.extras,
      extras.map(({ name }) => ({ name, state: "running" })),
    );

    const pidOf = async (pattern: RegExp) =>
      Number((await until(`${pattern}`, async () => pattern.exec(await readOutput(p.name))))[1]);
    const pids = await Promise.all([
      p.number("server"),
      pidOf(/^tree │ orphan (\d+)$/m),
      pidOf(/^tree │ below (\d+)$/m),
      pidOf(/^stubborn │ (\d+)$/m),
    ]);
    const looks = await until("what it sees", async () =>
      /^looks │ (.*)$/m.exec(await readOutput(p.name)),
    );
    assert.equal(
      looks[1],
      `${p.dir}  true PORTMATES_HOME,PORTMATES_PORTS,PORTMATES_RUN,PORTMATES_GROUP`,
    );

    await p.stop();
    assert.deepEqual(await left(running.run?.pid as number, pids), []);
    assert.equal(await p.run(), null);
    const output = await readOutput(p.name);
    assert.doesNotMatch(output, /stdin ended|goes on without/);
    assert.match(output, /was stopped\.\n$/);
  });

  it("count as use when they print, and an unused project says why it was stopped", async (t) => {
    const p = project(t);
    const extra = `console.log("here"); ${WAITS}`;
    const began = Date.now();
    await startInBackground(p.checkout, p.beside({ extra }));
    const usedAt = await until("the note", async () => (await p.run())?.usedAt);
    assert.ok(usedAt >= began && usedAt <= Date.now());
    const { pid = 0 } = (await p.run()) ?? {};
    await p.stop("idle");
    assert.deepEqual(await left(pid), []);
    const { run, lastRun } = await p.recorded();
    assert.equal(run, null);
    assert.equal(lastRun?.failed, false);
    assert.equal(lastRun?.resume, undefined);
    assert.equal(
      (await readOutput(p.name)).trimEnd().split("\n").at(-1),
      `portmates: ${p.name} was stopped, because nobody used it for 4 hours. ` +
        `Start it again with: portmates start ${p.name}`,
    );
  });

  it("are stopped when the project ends by itself, before the run is over", async (t) => {
    const p = project(t);
    const main = `require("node:http").createServer(() => process.exit(3)).listen(${p.publicPort})`;
    const extra = `process.on("SIGTERM", () => {
        const { checkouts } = JSON.parse(require("fs").readFileSync(${JSON.stringify(registryFile())}));
        const { run } = checkouts.find(({ name }) => name === "${p.name}");
        console.log("asked, still recorded: " + Boolean(run));
        setTimeout(() => { process.stdout.write("bye"); process.exit(1); }, 200);
      });
      console.log("here"); ${WAITS}`;
    const start = { ...p.starting("node", "-e", main), extras: p.beside({ extra }).extras };
    await startInBackground(p.checkout, start);
    const { pid } = (await p.run()) ?? { pid: 0 };
    await until("both", async () => (await readOutput(p.name)).includes("extra │ here"));
    await until("the end", async () => {
      await fetchText(p.privatePort);
      return (await p.run()) === null;
    });
    await until("the run itself to end", () => !isAlive(pid));
    assert.deepEqual(await left(pid), []);
    assert.equal((await p.recorded()).lastRun?.failed, true);
    assert.match(
      // It may have been ready before that, or not.
      (await readOutput(p.name)).replace(/^portmates: .* is ready at .*\n/m, ""),
      new RegExp(
        "extra │ here\nextra │ asked, still recorded: true\nextra │ bye\n" +
          `portmates: ${p.name} ended by itself, with code 3\\.\n$`,
      ),
      "asked once, and given time",
    );
  });

  it("are asked at once when the project ends by itself, and again before they are killed", async (t) => {
    const p = project(t);
    const main = `require("node:http").createServer(() => process.exit(3)).listen(${p.publicPort})`;
    // Without the first time, it would only be asked once: when its time is over. How long that
    // takes on this computer says nothing.
    const extra = `process.on("SIGTERM", () => console.log("asked")); console.log("here"); ${WAITS}`;
    const start = { ...p.starting("node", "-e", main), extras: p.beside({ extra }).extras };
    await startInBackground(p.checkout, start);
    await until("both", async () => (await readOutput(p.name)).includes("extra │ here"));
    await until("the end", async () => {
      await fetchText(p.privatePort);
      return (await p.run()) === null;
    });
    assert.equal((await readOutput(p.name)).match(/^extra │ asked$/gm)?.length, 2);
  });

  it("are stopped too when the project ends at once", async (t) => {
    const p = project(t);
    // The extra is the only program anywhere with this argument.
    const mark = `extra-of-${process.pid}`;
    const extras = [{ name: "extra", command: ["node", "-e", WAITS, mark] }];
    const start = { ...p.starting("/usr/bin/false"), extras };
    // Depending on which is first, it was seen running or it wasn't.
    await startInBackground(p.checkout, start).catch(() => {});
    await until("the end", async () => (await p.run()) === null);
    const { lastRun } = await p.recorded();
    assert.equal(lastRun?.failed, true);
    const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", "command="]);
    assert.ok(!stdout.split("\n").some((command) => command.endsWith(mark)));
  });

  it("the project goes on without one that ends", async (t) => {
    const p = project(t);
    const start = p.beside({
      done: "console.log('all generated')",
      crashes: "process.stderr.write('no backend'); process.exit(2)",
      killed: "process.kill(process.pid, 'SIGKILL')",
      stays: WAITS,
    });
    start.extras.push({ name: "typo", command: ["no-such-tool", "dev"] });
    await startInBackground(p.checkout, start);
    const states = await until("their ends", async () => {
      const extras = (await p.run())?.extras ?? [];
      return extras.filter(({ state }) => state === "running").length === 1 ? extras : null;
    });
    assert.deepEqual(Object.fromEntries(states.map(({ name, state }) => [name, state])), {
      done: "ended",
      crashes: "failed",
      killed: "failed",
      stays: "running",
      typo: "failed",
    });
    const output = await readOutput(p.name);
    for (const lines of [
      `done │ all generated\nportmates: done ended, with code 0.`,
      `crashes │ no backend\nportmates: crashes ended, with code 2.`,
      `portmates: killed was ended by SIGKILL.`,
      `portmates: typo couldn't be started: there is no command "no-such-tool".`,
    ]) {
      const [last, ...before] = lines.split("\n").reverse();
      assert.ok(output.includes(`${last} ${p.name} goes on without it.\n`), output);
      for (const line of before) assert.ok(output.indexOf(line) < output.indexOf(last as string));
    }
    assert.equal(await until("the server", () => fetchText(p.privatePort)), "server");
    await p.stop();
    assert.equal((await p.recorded()).lastRun?.failed, false);
  });

  it("whole lines only, however everybody writes, and still no endless file", async (t) => {
    const p = project(t);
    // The project writes many whole lines, then the beginning of one, and stays there.
    const main = `
      for (let i = 0; i < 20000; i++) console.log("main " + i + " " + "m".repeat(50) + ".");
      process.stdout.write("half a line");
      require("fs").writeFileSync("half", "");
      ${WAITS}`;
    const extra = `
      const { existsSync, writeSync } = require("fs");
      const lines = (from, to) => {
        const all = Buffer.from(Array.from({ length: to - from }, (_, i) => "é".repeat(50) + (from + i) + ".\\n").join(""));
        // Pieces that end anywhere, also within a character.
        for (let at = 0; at < all.length; at += 7777) process.stdout.write(all.subarray(at, at + 7777));
      };
      lines(0, 30000);
      const timer = setInterval(() => {
        if (!existsSync("half")) return;
        clearInterval(timer);
        lines(30000, 60000);
        console.log("long " + "日".repeat(100_000) + ".");
        process.stdout.write("the end");
      }, 5);`;
    const start = { ...p.starting("node", "-e", main), extras: p.beside({ extra }).extras };
    await startInBackground(p.checkout, start);
    const file = outputFile(p.name);
    await until("everything", async () =>
      (await readOutput(p.name)).includes("goes on without it"),
    );
    // Read directly, because it is more than readOutput gives. Not while it is being shortened:
    // now nobody writes any more, so once it is short enough it stays as it is.
    await until("a shorter file", async () => (await stat(file)).size <= 2 * 1024 * 1024);
    const output = withoutMarks(readFileSync(file, "utf8"));
    assert.match(output, /^extra │ the end$/m);
    assert.match(output, /^extra │ long 日{100000}\.$/m);
    const numbers: number[] = [];
    for (const line of output.split("\n").slice(0, -1)) {
      const found = /^(?:main \d+ m{50}\.|extra │ é{50}(\d+)\.)$/.exec(line);
      if (found?.[1]) numbers.push(Number(found[1]));
      const other = /^(half a line|extra │ (long 日+\.|the end)|portmates: .*)$/;
      assert.ok(found || other.test(line), `mixed: ${JSON.stringify(line.slice(0, 200))}`);
    }
    assert.ok(numbers.length > 3000);
    assert.ok(numbers.every((n, i) => i === 0 || n > (numbers[i - 1] as number)));
  });

  it("an extra's lines stay whole when the project writes its own in pieces", async (t) => {
    const p = project(t);
    const often = (rounds: number, each: string, last: string) => `
      const write = (text) => require("fs").writeSync(1, text);
      let n = 0;
      const more = () => {
        for (let i = 0; i < 50; i++, n++) { ${each} }
        if (n < ${rounds * 50}) setImmediate(more); else { ${last} }
      };
      more(); ${WAITS}`;
    const main = often(200, 'write("main <"); write(">\\n");', 'write("main done\\n");');
    // Not too much, so that nothing is shortened.
    const extra = often(200, 'console.log("line " + n + ".");', 'console.log("done");');
    const start = { ...p.starting("node", "-e", main), extras: p.beside({ extra }).extras };
    await startInBackground(p.checkout, start);
    await until("both", async () => {
      const text = await readOutput(p.name);
      return text.includes("main done") && text.includes("extra │ done");
    });
    const output = withoutMarks(readFileSync(outputFile(p.name), "utf8"));
    const numbers: number[] = [];
    for (const line of output.split("\n").slice(0, -1)) {
      const found = /^extra │ line (\d+)\.$/.exec(line);
      if (found) numbers.push(Number(found[1]));
      const other = /^(main <>|main <|>|main done|extra │ done|portmates: .*)$/;
      assert.ok(found || other.test(line), `mixed: ${JSON.stringify(line.slice(0, 200))}`);
    }
    assert.deepEqual(
      numbers,
      Array.from({ length: 10_000 }, (_, i) => i),
    );
  });

  it("a stop during the start leaves nothing, whenever it comes", async (t) => {
    const p = project(t);
    const start = p.beside({ one: `console.log("one " + process.pid);${WAITS}`, two: WAITS });
    for (const moment of ["claimed", "started"]) {
      const starting = startInBackground(p.checkout, start).catch((error: Error) => error);
      const { pid } = await until(moment, async () => {
        const current = await p.run();
        return moment === "started" ? current?.start && current : current;
      });
      await p.stop();
      const error = await starting;
      if (error) assert.match(error.message, /didn't start:\n(.*\n)*.*was stopped/);
      assert.equal(await p.run(), null);
      assert.deepEqual(await left(pid), []);
    }
  });

  it("a stop before the command starts means that nothing does", async (t) => {
    const stopped = run(t, {
      cwd: await folder(t),
      ports: [await mapping()],
      command: ["node", "-e", "console.log('ran')"],
      stopAtOnce: true,
      env: {
        PORTMATES_BACKGROUND: "1",
        PORTMATES_EXTRAS: JSON.stringify([{ name: "x", command: ["echo", "ran"] }]),
      },
    });
    assert.equal((await stopped.result).code, 143);
    await stopped.closed;
    assert.equal(stopped.stdout, "");
    assert.equal(stopped.stderr, "portmates: bakery was stopped before its command started.\n");
    assert.deepEqual(stopped.ending, { interrupted: true });
  });

  it("a stop is noted before the signal, with how it was asked", async (t) => {
    const p = project(t);
    const script = `process.on("SIGTERM", () => {
        const { checkouts } = JSON.parse(require("fs").readFileSync(${JSON.stringify(registryFile())}));
        console.log("noted " + checkouts.find(({ name }) => name === "${p.name}").run.stop);
        process.exit();
      });
      console.log("up 1"); ${WAITS}`;
    for (const how of ["all", "one", undefined] as const) {
      await startInBackground(p.checkout, p.starting("node", "-e", script));
      await p.number("up");
      await p.stop(how);
      assert.match(await readOutput(p.name), new RegExp(`^noted ${how ?? "one"}$`, "m"));
    }
  });

  it("what was stopped with all others, or cut short, can be resumed as it was", async (t) => {
    const p = project(t);
    const start = p.beside({ extra: `console.log("here"); ${WAITS}` });
    const ways: [unknown, () => Promise<void>][] = [
      [true, () => p.stop("all")],
      [undefined, () => p.stop("one")],
      [true, async () => void process.kill((await p.run())?.pid as number, "SIGTERM")],
    ];
    let next: StartCommand = start;
    for (const [resume, end] of ways) {
      await startInBackground(p.checkout, next);
      await until("the extra", async () => (await readOutput(p.name)).includes("extra │ here"));
      await end();
      await until("the end", async () => (await p.run()) === null);
      const { lastRun } = await p.recorded();
      assert.equal(lastRun?.resume, resume);
      next = startOf(lastRun as LastRun);
      assert.deepEqual(next, start);
    }
  });

  it("a project that failed stays failed when it is stopped while its extras end", async (t) => {
    const extra = `process.on("SIGTERM", () => { console.log("asked"); setTimeout(process.exit, 400); });
      console.log("ready"); ${WAITS}`;
    const failing = run(t, {
      cwd: await folder(t),
      ports: [await mapping()],
      command: [
        "node",
        "-e",
        `process.stdin.resume(); setInterval(() => { if (require("fs").existsSync("go")) process.exit(3); }, 5)`,
      ],
      env: {
        PORTMATES_BACKGROUND: "1",
        PORTMATES_EXTRAS: JSON.stringify([{ name: "extra", command: ["node", "-e", extra] }]),
      },
    });
    await until("the extra", () => failing.stdout.includes("extra │ ready"));
    const dir = failing.runs.find((record) => record?.start)?.start?.cwd as string;
    await writeFile(join(dir, "go"), "");
    await until("its stop", () => failing.stdout.includes("extra │ asked"));
    failing.child.kill("SIGTERM");
    assert.equal((await failing.result).code, 3);
    assert.deepEqual(failing.ending, { failed: true, interrupted: false });
  });

  it("only a background run has them, and only ones that make sense", async (t) => {
    const cwd = await folder(t);
    const ports = [await mapping()];
    const command = ["node", "-e", `console.log("sees " + process.env.PORTMATES_EXTRAS)`];
    const extra = { name: "x", command: ["node", "-e", "console.log('ran')"] };
    const terminal = run(t, {
      cwd,
      ports,
      command,
      env: { PORTMATES_EXTRAS: JSON.stringify([extra]) },
    });
    assert.equal((await terminal.result).code, 0);
    await terminal.closed;
    assert.equal(terminal.stdout, "sees undefined\n");

    for (const nonsense of [
      "{",
      "{}",
      "[null]",
      `[{"name":"x"}]`,
      `[{"name":"x","command":[]}]`,
      `[{"name":"x","command":["a\\u0000"]}]`,
      JSON.stringify([extra, extra]),
    ]) {
      const env = { PORTMATES_BACKGROUND: "1", PORTMATES_EXTRAS: nonsense };
      const { error } = await run(t, { cwd, ports, command, env }).result;
      assert.match(error ?? "", /^PortmatesError: What to start beside bakery/, nonsense);
    }
  });

  it("labels lines wherever their bytes are cut", () => {
    const text = "one\n\nzwei ü\r\n日本 😀\nlast 😀";
    const bytes = Buffer.from(text);
    const expected = "a? │ one\na? │ \na? │ zwei ü\r\na? │ 日本 😀\na? │ last 😀\n";
    const label = (chunks: Buffer[]) => {
      const written: string[] = [];
      const lines = new LabelledLines("a\x1b", (whole) => written.push(whole.toString()));
      for (const chunk of chunks) lines.add(chunk);
      lines.end();
      lines.end();
      assert.ok(written.every((part) => part.endsWith("\n") && !part.includes("\ufffd")));
      return written.join("");
    };
    for (let at = 0; at <= bytes.length; at++) {
      assert.equal(label([bytes.subarray(0, at), bytes.subarray(at)]), expected);
    }
    assert.equal(label([...bytes].map((byte) => Buffer.from([byte]))), expected);

    // Without any line break it has to be cut somewhere, but not within a character.
    const long = "😀日ü".repeat(300_000);
    const all = Buffer.from(long);
    const chunks = Array.from({ length: Math.ceil(all.length / 9999) }, (_, i) =>
      all.subarray(i * 9999, (i + 1) * 9999),
    );
    const parts = label(chunks).split("\n").slice(0, -1);
    assert.ok(parts.length > 1 && parts.every((part) => part.startsWith("a? │ ")));
    assert.equal(parts.map((part) => part.slice(5)).join(""), long);
  });
});
