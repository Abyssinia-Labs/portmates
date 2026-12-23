// With the real command line, registry and proxy, in a home of their own.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  adoptOutput,
  readOutput,
  removeOutput,
  startInBackground,
  withoutMarks,
} from "../../src/background.ts";
import { outputFile } from "../../src/paths.ts";
import { listProcesses } from "../../src/processes.ts";
import { fetchText, fixture, isAlive, until } from "./helpers.ts";
import { realHome } from "./home.ts";

const START = fixture("start.ts");
const exec = promisify(execFile);
const { root, project } = await realHome(8);

describe("in the background", { concurrency: true }, () => {
  it("goes on when the program that started it and its terminal are gone", async (t) => {
    const p = project(t);
    const input = JSON.stringify({ checkout: p.checkout, start: p.server, stay: true });
    const terminal = spawn("/bin/sh", [
      "-c",
      'cat | exec /usr/bin/script -q /dev/null "$@"',
      "sh",
      process.execPath,
      "--no-warnings",
      START,
      input,
    ]);
    let shown = "";
    terminal.stdout.on("data", (data) => {
      shown += data;
    });
    const started = await until("the start", () => /started (\d+)/.exec(shown));
    const starter = Number(started[1]);
    let open = true;
    t.after(() => {
      if (open) process.kill(starter, "SIGKILL");
      terminal.stdin.end();
    });
    const server = await p.number("server");
    const runner = (await p.run())?.pid as number;

    // While it is still there: afterwards nothing has this terminal any more.
    const pids = `${runner},${server}`;
    const { stdout: terminals } = await exec("/bin/ps", ["-o", "tty=", "-p", pids]);
    assert.deepEqual(terminals.trim().split(/\s+/), ["??", "??"]);
    const { stdout: files } = await exec("/usr/sbin/lsof", ["-w", "-p", pids, "-Fn"]);
    assert.doesNotMatch(files, /\/dev\/(tty|pty)/, "nothing holds a terminal open");

    const all = await listProcesses();
    const parent = all.find(({ pid }) => pid === starter)?.parent as number;
    process.kill(parent, "SIGKILL"); // script(1), which is this terminal's window.
    await until("the program to end with its terminal", () => !isAlive(starter));
    open = false;

    assert.equal(await fetchText(p.privatePort), "server");

    await p.stop();
    const left = (await listProcesses()).filter(
      ({ pid, group, zombie }) => !zombie && (pid === server || group === runner),
    );
    assert.deepEqual(left, []);
    assert.equal(await p.run(), null);
  });

  it("keeps the output private, and tells the project nothing", async (t) => {
    const p = project(t);
    const script = `
      process.stdin.on("end", () => console.log("stdin ended")).resume();
      console.log("sees", Object.keys(process.env).filter((key) => /^PORTMATES_/.test(key)).join());
      setTimeout(() => console.log("\\x1b[32mgreen\\x1b[0m"), 300);
      setInterval(() => {}, 1000);`;
    await startInBackground(p.checkout, p.starting("node", "-e", script));
    const output = await until("the output", async () => {
      const text = await readOutput(p.name);
      return text.includes("green") ? text : null;
    });
    assert.match(output, /^sees PORTMATES_HOME,PORTMATES_PORTS,PORTMATES_RUN,PORTMATES_GROUP$/m);
    assert.ok(output.includes("\x1b[32mgreen\x1b[0m"), "as it was written");
    assert.doesNotMatch(output, /stdin ended/);
    assert.match(output, new RegExp(`Once ${p.name} is up.*portmates open ${p.name}`));
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    assert.equal(await mode(outputFile(p.name)), 0o600);
    assert.equal(await mode(dirname(outputFile(p.name))), 0o700);

    const run = await p.run();
    await assert.rejects(startInBackground(p.checkout, p.server), {
      name: "PortmatesError",
      message: `${p.name} is already running (process ${run?.pid}).`,
    });
    await p.stop();
    assert.match(await readOutput(p.name), new RegExp(`portmates: ${p.name} was stopped\\.\n$`));

    // The next start replaces it.
    await startInBackground(p.checkout, p.server);
    await p.number("server");
    assert.doesNotMatch(await readOutput(p.name), /green/);
    await p.stop();
    await removeOutput(p.name);
    await removeOutput(p.name);
    assert.equal(await readOutput(p.name), "");
  });

  it("two starts at once give one project and one error", async (t) => {
    const p = project(t);
    const results = await Promise.allSettled([
      startInBackground(p.checkout, p.server),
      startInBackground(p.checkout, p.server),
    ]);
    const errors = results.flatMap((result) => (result.status === "rejected" ? result.reason : []));
    assert.equal(errors.length, 1);
    const run = await p.run();
    assert.equal(errors[0].name, "PortmatesError");
    assert.equal(errors[0].message, `${p.name} is already running (process ${run?.pid}).`);
    await p.number("server"); // The output is the winner's.
    assert.equal(await fetchText(p.privatePort), "server");
    const files = await readdir(dirname(outputFile(p.name)));
    assert.deepEqual(
      files.filter((file) => file.startsWith(`${p.name}.`)),
      [`${p.name}.log`],
    );
  });

  it("says why a command couldn't be started", async (t) => {
    const p = project(t);
    await assert.rejects(startInBackground(p.checkout, p.starting("no-such-tool", "dev")), {
      name: "PortmatesError",
      message: new RegExp(`^${p.name} didn't start:\nCouldn't find the command "no-such-tool"`),
    });
    assert.match(await readOutput(p.name), /Couldn't find the command/);
    assert.equal(await p.run(), null);

    await rm(p.dir, { recursive: true });
    await assert.rejects(startInBackground(p.checkout, p.server), {
      name: "PortmatesError",
      message: new RegExp(`its folder .* is gone.*portmates forget ${p.name}$`),
    });
  });

  it("a command that ends at once leaves its reason", async (t) => {
    const p = project(t);
    const script = "console.error('one\\ntwo\\nboom'); process.exit(3)";
    // Depending on which is first, it was seen running or it wasn't.
    const error = await startInBackground(p.checkout, p.starting("node", "-e", script)).then(
      () => null,
      (reason: Error) => reason.message,
    );
    if (error) assert.match(error, /didn't start:\n.*\n.*\n.*with code 3\.$/);
    await until("the end", async () => (await p.run()) === null);
    const output = await readOutput(p.name);
    assert.match(output, /^boom$/m);
    assert.match(output, new RegExp(`portmates: ${p.name} ended by itself, with code 3\\.\n$`));
  });

  it("drops the oldest output while the project writes on", async (t) => {
    const p = project(t);
    // 12 MB, then a line now and then.
    const script = `
      let n = 0;
      const line = () => console.log("line " + n++ + " " + "é".repeat(50) + ".");
      const more = () => {
        for (let i = 0; i < 1000; i++) line();
        if (n < 110000) setImmediate(more);
        else { console.log("all written"); setInterval(line, 20); }
      };
      more();`;
    await startInBackground(p.checkout, p.starting("node", "-e", script));
    await until("all of it", async () => (await readOutput(p.name)).includes("all written"));
    const file = outputFile(p.name);
    await until("a shorter file", async () => (await stat(file)).size <= 2 * 1024 * 1024);
    const before = (await stat(file)).size;
    await until("more lines", async () => (await stat(file)).size > before + 1000);

    const lines = withoutMarks(readFileSync(file, "utf8")).split("\n").slice(0, -1);
    const numbers = lines.flatMap((line) => {
      if (line === "all written" || line.startsWith("portmates: ")) return [];
      const match = /^line (\d+) é{50}\.$/.exec(line);
      assert.ok(match, `a damaged line: ${JSON.stringify(line.slice(0, 200))}`);
      return Number(match[1]);
    });
    assert.ok(numbers.length > 5000);
    assert.ok(numbers.every((n, index) => index === 0 || n > (numbers[index - 1] as number)));
    assert.ok((numbers.at(-1) as number) > 110_000);
  });

  it("shows the last part, and never half a character", async () => {
    const file = outputFile("made-up");
    await mkdir(dirname(file), { recursive: true });
    assert.equal(await readOutput("made-up"), "");
    for (const shift of ["", "x", "xx"]) {
      const whole = Buffer.from(shift + "日".repeat(200_000));
      await writeFile(file, whole.subarray(0, whole.length - 1));
      const shown = await readOutput("made-up");
      assert.match(shown, /^日+$/);
      assert.ok(shown.length > 87_000 && shown.length <= 87_382, `${shown.length}`);
    }
    await writeFile(file, `${"a line\n".repeat(50_000)}the end`);
    assert.match(await readOutput("made-up"), /^(a line\n)+the end$/);
  });

  it("shortening it never joins pieces of different lines", async () => {
    const file = outputFile("cut");
    await mkdir(dirname(file), { recursive: true });
    const line = `${"a".repeat(99)}\n`;
    for (const [end, expected] of [
      ["half a", "\nhalf a\nof another\n"],
      ["whole\n", "\nwhole\nof another\n"],
    ] as const) {
      process.env.PORTMATES_OUTPUT = join(dirname(file), "cut.new");
      await writeFile(process.env.PORTMATES_OUTPUT, line.repeat(25_000) + end);
      adoptOutput("cut")?.close();
      delete process.env.PORTMATES_OUTPUT;
      assert.ok((await stat(file)).size <= 1024 * 1024 + 2);
      // Written by the project after the cut, which may have taken what came before it.
      await appendFile(file, "of another\n");
      const output = await readOutput("cut");
      assert.ok(output.startsWith(line) && output.endsWith(line + expected.slice(1)), end);
    }
  });

  it("works from the build", async (t) => {
    const p = project(t);
    const source = fileURLToPath(new URL("../..", import.meta.url));
    const built = join(root, "built");
    await mkdir(built);
    await cp(join(source, "package.json"), join(built, "package.json"));
    const config = join(source, "tsconfig.build.json");
    await exec(join(source, "node_modules/.bin/tsc"), [
      ...["-p", config],
      ...["--outDir", join(built, "dist")],
    ]);
    const hook = "hook/port-hook.cjs";
    await cp(join(source, "src", hook), join(built, "dist", hook));

    const module = join(built, "dist/background.js");
    const input = JSON.stringify({ module, checkout: p.checkout, start: p.server });
    const { stdout } = await exec(process.execPath, ["--no-warnings", START, input]);
    assert.match(stdout, /^started/);
    assert.equal(await until("the server", () => fetchText(p.privatePort)), "server");
    const { stdout: command } = await exec("/bin/ps", [
      ...["-o", "command=", "-p", String((await p.run())?.pid)],
    ]);
    assert.ok(command.includes(join(built, "dist/cli.js")), command);
    assert.ok(existsSync(outputFile(p.name)));
  });
});
