// A command that is killed can't end what it started, and that isn't always in its process group.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { readOutput, startInBackground } from "../../src/background.ts";
import { Family } from "../../src/family.ts";
import { answersOn } from "../../src/listeners.ts";
import { listProcesses, type ProcessInfo } from "../../src/processes.ts";
import { fixture, folder, isAlive, until } from "./helpers.ts";
import { realHome } from "./home.ts";

const { project } = await realHome(9);

const FILES = {
  // Says when it is asked to end, so that the test sees that nothing was killed right away.
  "server.cjs": `const [port, label] = process.argv.slice(2);
    process.on("SIGTERM", () => { console.log(label + " was asked"); process.exit(); });
    require("node:http").createServer((_, response) => response.end(label))
      .listen(Number(port), () => console.log(label + " " + process.pid));`,
  // Both servers get a process group of their own, as from a script that ends them itself.
  "main.cjs": `const { spawn } = require("node:child_process");
    for (const [port, label] of [["0", "beside"], [process.env.PORT, "app"]]) {
      const options = { detached: true, stdio: "inherit" };
      spawn(process.execPath, ["server.cjs", port, label], options);
    }
    console.log("main " + process.pid);
    setInterval(() => {}, 1000);`,
};

/** Runs main.cjs, until both of its servers are up. */
async function start(t: TestContext) {
  const p = project(t);
  for (const [name, content] of Object.entries(FILES)) await writeFile(join(p.dir, name), content);
  await startInBackground(p.checkout, p.starting("node", "main.cjs"));
  const [main, beside, app] = await Promise.all(["main", "beside", "app"].map(p.number));
  const pids = { main, beside, app } as Record<"main" | "beside" | "app", number>;
  // Whatever becomes of the test: these pids are from this project's own output.
  t.after(() => {
    for (const pid of [pids.beside, pids.app]) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  return { ...p, pids };
}

describe("a command that is killed", () => {
  it("takes with it what it started, but nothing of an identical project", async (t) => {
    const [killed, other] = [await start(t), await start(t)];
    process.kill(killed.pids.main, "SIGKILL");
    await until("the end of the run", async () => (await killed.run()) === null);
    assert.deepEqual([killed.pids.beside, killed.pids.app].filter(isAlive), []);
    const output = await readOutput(killed.name);
    assert.match(output, /^beside was asked$/m);
    assert.match(output, /^app was asked$/m);
    assert.match(output, /ended by itself, with code 137\.\n$/);
    assert.equal(await answersOn(killed.privatePort), false);

    assert.ok(Object.values(other.pids).every(isAlive));
    assert.doesNotMatch(await readOutput(other.name), /was asked/);
    await other.stop();
    assert.deepEqual(Object.values(other.pids).filter(isAlive), []);
  });
});

/**
 * Kills itself once a detached server of its own has a child, long before the run first
 * looks. The server is below a shell, whose environment ps doesn't show.
 */
const HASTY = {
  "backend.cjs": `const { spawn } = require("node:child_process");
    if (process.argv[2] === "child") setInterval(() => {}, 1000);
    else spawn(process.execPath, [__filename, "child"], { stdio: "inherit" });
    process.stdout.write((process.argv[2] ?? "backend") + " " + process.pid + "\\n");`,
  "hasty.cjs": `const { spawn } = require("node:child_process");
    const command = ["-c", "node backend.cjs; true"];
    const { pid, stdout } = spawn("/bin/sh", command, { detached: true });
    process.stdout.write("shell " + pid + "\\n");
    let output = "";
    stdout.on("data", (data) => {
      process.stdout.write(data);
      output += data;
      if (!/child \\d/.test(output) || !/backend \\d/.test(output)) return;
      process.kill(process.pid, "SIGKILL");
    });`,
};

it("leaves nothing of a command that is killed before the run first looked", async (t) => {
  const p = project(t);
  for (const [name, content] of Object.entries(HASTY)) await writeFile(join(p.dir, name), content);
  // The very same, killed too, but from another run of this checkout.
  const env = {
    ...process.env,
    PORTMATES_PORTS: `${p.publicPort}:${p.privatePort}`,
    PORTMATES_RUN: "1-1",
  };
  const twin = spawn(process.execPath, ["hasty.cjs"], { cwd: p.dir, env });
  let said = "";
  twin.stdout.on("data", (data) => {
    said += data;
  });
  const labels = ["shell", "backend", "child"];
  const twins = await Promise.all(
    labels.map(async (label) =>
      Number((await until(label, () => new RegExp(`${label} (\\d+)`).exec(said)))[1]),
    ),
  );
  await startInBackground(p.checkout, p.starting("node", "hasty.cjs"));
  const pids = await Promise.all(labels.map(p.number));
  t.after(() => {
    for (const pid of [...twins, ...pids]) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  await until("the end of the run", async () => (await p.run()) === null);
  assert.deepEqual(pids.filter(isAlive), []);
  assert.deepEqual(twins.filter(isAlive), twins);
});

/** A project whose command starts another one, and does `then` once that has started. */
async function startNested(t: TestContext, stay: boolean, then: string) {
  const [p, other] = [project(t), project(t)];
  // Below a shell, whose environment ps doesn't show. The helper holds no port.
  const helper = `node -e 'console.log("helper " + process.pid); setInterval(() => {}, 1000)'`;
  const server = other.server.command.map((part) => `"${part}"`).join(" ");
  const command = ["sh", "-c", `${helper} & ${server}; true`];
  const start = { ...other.server, command };
  const input = JSON.stringify({ checkout: other.checkout, start, stay });
  const script = `const { spawn } = require("node:child_process");
    const args = ["--no-warnings", ${JSON.stringify(fixture("start.ts"))}, ${JSON.stringify(input)}];
    const it = spawn(process.execPath, args);
    const then = () => { ${then} };
    if (${stay}) it.stdout.once("data", then);
    else it.once("exit", then);`;
  await startInBackground(p.checkout, p.starting("node", "-e", script));
  const pids = await Promise.all([other.number("server"), other.number("helper")]);
  t.after(() => {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  return { p, other, pids };
}

for (const stay of [true, false]) {
  const starter = stay ? "is still there" : "has just ended";
  it(`leaves another project alone that it had started, when what did that ${starter}`, async (t) => {
    const die = `process.kill(process.pid, "SIGKILL");`;
    const { p, other, pids } = await startNested(t, stay, die);
    await until("the end of the run", async () => (await p.run()) === null);
    assert.deepEqual(pids.filter(isAlive), pids);
    assert.doesNotMatch(await readOutput(other.name), /was stopped|ended/);
    assert.ok(isAlive((await other.run())?.pid ?? 0));
  });
}

it("ends all of a project that another one had started, and nothing of that one", async (t) => {
  const { p, other, pids } = await startNested(t, true, `console.log("main " + process.pid);`);
  const main = await p.number("main");
  await other.stop();
  assert.deepEqual(pids.filter(isAlive), []);
  assert.ok(isAlive(main));
});

describe("what belongs to a run", () => {
  it("is what was cut off, not what left while the command went on", async (t) => {
    const dir = await folder(t, {
      "wait.cjs": `console.log(process.argv[2] + " " + process.pid); setInterval(() => {}, 1000);`,
      // As daemons do: the process that starts it ends at once.
      "leave.cjs": `require("node:child_process")
        .spawn(process.execPath, ["wait.cjs", "daemon"], { detached: true, stdio: "inherit" })
        .unref();`,
      "main.cjs": `const { spawn } = require("node:child_process");
        const options = { detached: true, stdio: "inherit" };
        spawn(process.execPath, ["wait.cjs", "server"], options);
        spawn(process.execPath, ["leave.cjs"], options)
          .on("exit", () => console.log("gone 0"));`,
    });
    const main = spawn(process.execPath, ["main.cjs"], { cwd: dir });
    const ended = new Promise((resolve) => main.once("exit", resolve));
    let output = "";
    main.stdout.on("data", (data) => {
      output += data;
    });
    const pidOf = async (label: string) =>
      Number((await until(label, () => new RegExp(`^${label} (\\d+)`, "m").exec(output)))[1]);
    const [server, daemon] = await Promise.all([pidOf("server"), pidOf("daemon"), pidOf("gone")]);
    t.after(() => {
      main.kill("SIGKILL");
      for (const pid of [server, daemon]) process.kill(pid, "SIGKILL");
    });

    const family = new Family({ pid: process.pid, startedAt: 0 }, [main.pid as number]);
    const pids = async () => {
      family.note(await listProcesses(), performance.now());
      return family.members.map(({ pid }) => pid);
    };
    await pids();
    const both = await pids();
    assert.ok(both.includes(server) && !both.includes(daemon));
    main.kill("SIGKILL");
    await ended;
    assert.deepEqual(await pids(), [server]);
  });

  /** A list with this run (1000), its command (1001), and these: pid, parent and start. */
  const list = (isUp: boolean, ...others: [number, number, number][]): ProcessInfo[] =>
    [[1000, 1, 1], ...(isUp ? [[1001, 1000, 2]] : []), ...others].map(
      ([pid = 0, parent = 0, startedAt = 0]) => ({
        ...{ pid, parent, startedAt, group: pid, user: 501, zombie: false, command: "node" },
      }),
    );
  const after = (...lists: ProcessInfo[][]) => {
    const family = new Family({ pid: 1000, startedAt: 1 }, [1001]);
    for (const [n, all] of lists.entries()) family.note(all, n);
    return family.members.map(({ pid }) => pid);
  };

  it("never has a process that only got the same number", () => {
    const before = list(true, [1002, 1001, 5], [1003, 1002, 5]);
    assert.deepEqual(after(before), [1001, 1002, 1003]);
    assert.deepEqual(after(before, list(false, [1002, 1, 5], [1003, 1002, 5])), [1002, 1003]);
    assert.deepEqual(after(before, list(false, [1002, 1, 9], [1003, 1, 5])), [1003]);
    // The command's own number, too: this one isn't a child of the run.
    assert.deepEqual(after(before, list(false, [1001, 1, 9], [1004, 1001, 9])), []);
  });

  it("forgets what left only when the command goes on after that", () => {
    const below = list(true, [1002, 1001, 5], [1003, 1002, 5]);
    const away = list(true, [1003, 1, 5]);
    const cut = list(false, [1003, 1, 5]);
    assert.deepEqual(after(below, away, cut), [1003], "its parent ended just before the command");
    assert.deepEqual(after(below, away, away, cut), [], "it left on purpose");
    assert.deepEqual(after(below, [], cut), [1003], "a list that couldn't be read says nothing");
  });

  describe("and was never seen below its command", () => {
    // Looks at 0, 5,000 and 9,500 ms; the command is dead at 10,000. pid, parent, start.
    const settled: [number, number, number][] = [
      [1, 0, 0],
      [2000, 1, 5],
    ];
    const seen = (at: number, ...others: [number, number, number][]) =>
      [at, list(true, ...settled, ...others)] as const;
    const lost = (marked: number[], ...now: [number, number, number][]) => {
      const family = new Family({ pid: 1000, startedAt: 1 }, [1001]);
      family.note(seen(0)[1], 0);
      family.note(seen(5_000, [2001, 1, 6])[1], 5_000);
      family.note(seen(9_500, [2001, 1, 6], [2002, 1, 10])[1], 9_500);
      const all = list(false, ...settled, ...now);
      const newcomers = family.newcomers(all, 10_000);
      const found = family.lost(
        newcomers,
        newcomers.filter(({ pid }) => marked.includes(pid)),
      );
      return found.map(({ pid }) => pid).sort();
    };

    it("counts with the marker, and with a shell above it that hides its own", () => {
      assert.deepEqual(lost([3000], [3000, 1, 11], [3001, 1, 11]), [3000]);
      assert.deepEqual(lost([3001], [3000, 1, 11], [3001, 3000, 11]), [3000, 3001]);
    });

    it("counts when it only moved away in the last second, but not before", () => {
      assert.deepEqual(lost([2001, 2002], [2001, 1, 6], [2002, 1, 10]), [2002]);
    });

    it("counts as another process when only its number was there before", () => {
      assert.deepEqual(lost([2001], [2001, 1, 11]), [2001]);
    });

    it("doesn't count below a daemon, another program or the run itself", () => {
      assert.deepEqual(lost([3000], [2001, 1, 6], [3000, 2001, 11]), []);
      assert.deepEqual(lost([3000], [3000, 2000, 11]), []);
      assert.deepEqual(lost([3000], [3000, 1000, 11]), []);
      const early = new Family({ pid: 1000, startedAt: 20_000 }, [1001]);
      const all = list(false, [2000, 1, 18_000], [3000, 2000, 20_000], [3001, 1000, 20_000]);
      const marked = all.filter(({ pid }) => pid > 2000);
      assert.deepEqual(early.lost(early.newcomers(all, 100), marked), [], "before the first look");
    });
  });
});
