// Never the real login items: each test has a folder and a launchctl of its own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { DAILY_NAME, isDue, noteDay, openDailyItem } from "../../src/clean-up/daily.ts";
import { folder, tempFolder } from "../registry/helpers.ts";
import { DAY } from "./helpers.ts";

const LABEL = "com.portmates.clean-up";

function program(file: string, ...lines: string[]): string {
  writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(file, 0o755);
  return file;
}

function setUp(t: TestContext) {
  const root = tempFolder(t);
  const home = join(root, "home");
  process.env.PORTMATES_HOME = home;
  const agents = join(root, "LaunchAgents");
  const calls = join(root, "calls");
  const notes = join(root, "notes");
  const launchctl = program(join(root, "launchctl"), `echo "$1" >>"${calls}"`, "exit 1");
  const shell = program(join(root, "shell"), `exec /bin/sh -c "$4"`);
  const node = program(
    join(folder(root, "bin"), "node"),
    "shift",
    `[ "$2" = --help ] && exit 0`,
    `echo "$*" >>"${notes}"`,
  );
  const open = () => openDailyItem({ agents, launchctl, shell, nodes: [node], cli: "/x/cli.js" });
  const linesOf = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  return {
    ...{ root, home, agents, shell, open },
    plist: join(agents, `${LABEL}.plist`),
    script: join(home, DAILY_NAME),
    calls: () => linesOf(calls).filter((call) => call !== "print-disabled"),
    noted: () => linesOf(notes),
  };
}

test("macOS runs the clean-up once a day, from when it is set up", async (t) => {
  const { open, plist, script, calls, noted, root, shell } = setUp(t);
  const item = open();
  assert.deepEqual(await item.install(), []);
  assert.deepEqual(await item.install(), []);
  assert.deepEqual(calls(), ["bootout", "bootstrap"], "a second time changes nothing");
  execFileSync("/usr/bin/plutil", ["-lint", plist], { stdio: "pipe" });
  const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
  const { Label, ProgramArguments, RunAtLoad, StartCalendarInterval } = JSON.parse(String(json));
  assert.deepEqual(
    [Label, ProgramArguments, RunAtLoad, StartCalendarInterval],
    [LABEL, [script], true, { Hour: 9, Minute: 0 }],
  );
  execFileSync("/bin/sh", ["-n", script]);
  assert.equal(await isDue(), false, "it is loaded at once, which shouldn't clean up yet");
  assert.equal(await item.check(), "yes");
  const { status } = spawnSync(script, { cwd: "/", env: { HOME: root, SHELL: shell } });
  assert.equal(status, 0);
  assert.deepEqual(noted(), ["clean-up run --daily"]);

  await item.remove();
  assert.deepEqual([existsSync(plist), existsSync(script)], [false, false]);
  assert.equal(calls().at(-1), "bootout");
});

test("it says what is wrong with it, and leaves another Portmates' alone", async (t) => {
  const { open, plist, script, home, root } = setUp(t);
  const item = open();
  assert.deepEqual(await item.problems(false), []);
  assert.match((await item.problems(true)).join(), /the daily item is missing/);
  await item.install();
  writeFileSync(script, "#!/bin/sh\n");
  assert.match((await item.problems(true)).join(), /was changed, or is another version's/);
  await item.install();
  assert.deepEqual(await item.problems(true), []);

  process.env.PORTMATES_HOME = join(root, "other");
  const other = open();
  await assert.rejects(other.install(), /already a daily clean-up for another Portmates folder/);
  await other.remove();
  assert.ok(existsSync(plist));
  process.env.PORTMATES_HOME = home;
  await item.remove();
  assert.equal(existsSync(plist), false);
});

test("it is due once on each day", async (t) => {
  setUp(t);
  assert.equal(await isDue(), true);
  await noteDay();
  assert.equal(await isDue(), false);
  assert.equal(await isDue(Date.now() + DAY), true);
});
