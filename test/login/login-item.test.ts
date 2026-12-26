// Never the real login items: each test has a folder and a launchctl of its own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  FINISHED,
  ITEM_NAME,
  LABEL,
  type LoginItemOptions,
  openLoginItem,
} from "../../src/login-item.ts";
import { folder, tempFolder } from "../registry/helpers.ts";

function program(file: string, ...lines: string[]): string {
  writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(file, 0o755);
  return file;
}

/** What Portmates would do, written down instead: which one it was, and what it got. */
const portmates = (which: string, notes: string) => [
  `[ "$2" = --help ] && exit 0`,
  `echo "${which} $* PATH=$PATH HOME=$PORTMATES_HOME LEFT=$(env | grep -c PORTMATES_LOGIN)" >>"${notes}"`,
  `echo "${FINISHED}"`,
];

/** A home with a space and a quote, since a folder can have both. */
function setUp(t: TestContext, options: LoginItemOptions = {}) {
  const root = tempFolder(t);
  const home = join(root, "it's a home");
  process.env.PORTMATES_HOME = home;
  const agents = join(root, "Launch Agents");
  const notes = join(root, "notes");
  const bin = folder(root, "bin");
  // As the person's own: it adds to PATH, and prints things that nobody needs.
  const shell = program(
    join(root, "shell"),
    `[ "$1 $2 $3" = "-l -i -c" ] || exit 9`,
    `echo "secret from a startup file"`,
    `export PATH="${bin}:$PATH" TOKEN=secret`,
    `exec /bin/sh -c "$4"`,
  );
  const recorded = program(
    join(folder(root, "old node"), "node"),
    "shift",
    ...portmates("recorded", notes),
  );
  const launchctl = program(join(root, "launchctl"), "exit 1");
  const all = { agents, launchctl, shell, nodes: ["/nowhere/node", recorded], cli: "/x/cli.js" };
  const open = (more: LoginItemOptions = {}) => openLoginItem({ ...all, ...options, ...more });
  const script = join(home, ITEM_NAME);
  return {
    ...{ root, home, bin, notes, shell, script, launchctl, open },
    item: open(),
    plist: join(agents, `${LABEL}.plist`),
    log: join(home, "login.log"),
    noted: () => (existsSync(notes) ? readFileSync(notes, "utf8") : ""),
    /** As macOS runs it: the program in the plist, with next to nothing in its environment. */
    login: (SHELL = shell) => spawnSync(script, { cwd: "/", env: { HOME: root, SHELL } }).status,
  };
}

test("the login item is a valid plist that runs once, and goes again", async (t) => {
  const { item, plist, script, home, root } = setUp(t);
  await item.remove();
  await item.install();
  await item.install();
  execFileSync("/usr/bin/plutil", ["-lint", plist], { stdio: "pipe" });
  const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
  assert.deepEqual(JSON.parse(String(json)), {
    Label: LABEL,
    ProgramArguments: [script],
    RunAtLoad: true,
    ProcessType: "Interactive",
    AbandonProcessGroup: true,
  });
  assert.equal(statSync(plist).mode & 0o777, 0o644);
  assert.equal(statSync(script).mode & 0o777, 0o700);
  execFileSync("/bin/sh", ["-n", script]);
  assert.deepEqual(await item.problems(["shop"]), []);
  await item.remove();
  assert.deepEqual([readdirSync(home), readdirSync(join(root, "Launch Agents"))], [[], []]);
});

test("a login goes through the person's shell to the Portmates that is there now", async (t) => {
  const { item, bin, notes, noted, login, log, home, script, plist } = setUp(t);
  process.env.SOME_TOKEN = "secret";
  t.after(() => delete process.env.SOME_TOKEN);
  await item.install();
  program(join(bin, "portmates"), ...portmates("current", notes));
  assert.equal(login(), 0);
  assert.match(noted(), /^current autostart run PATH=\S*\/bin:.* LEFT=0\n$/);
  assert.ok(noted().includes(`HOME=${home} `), noted());
  assert.equal(readFileSync(log, "utf8"), `${FINISHED}\n`, "what the shell prints isn't kept");
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(script, "utf8") + readFileSync(plist, "utf8"), /secret/);
  assert.deepEqual(readdirSync(home).sort(), ["login.log", ITEM_NAME]);
});

test("without a Portmates that works on PATH, it takes the one it was made with", async (t) => {
  const { item, bin, noted, login } = setUp(t);
  await item.install();
  // One for another Node, which is too old for it.
  program(join(bin, "portmates"), "exit 1");
  assert.equal(login(), 0);
  assert.match(noted(), /^recorded autostart run PATH/);
  assert.match(noted(), /PATH=\S*\/bin:.*:\/.*\/old node HOME=/, "npm is beside that Node");
  assert.equal(await item.check(), "yes");
});

test("when Portmates is gone, the log and doctor say so", async (t) => {
  const { open, login, log, noted } = setUp(t);
  const item = open({ nodes: ["/nowhere/node"] });
  await item.install();
  assert.equal(await item.check(), "no");
  assert.equal(existsSync(log), false, "a check leaves nothing");
  assert.equal(login(), 1);
  assert.match(readFileSync(log, "utf8"), /^Portmates wasn't found.*`portmates doctor` says\.\n$/s);
  assert.deepEqual(await item.problems(["shop"]), [], "it may still be busy");
  const earlier = new Date(Date.now() - 600_000);
  utimesSync(log, earlier, earlier);
  const later = open({ bootedAt: Date.now() - 900_000 });
  assert.match((await later.problems(["shop"])).join(), /weren't started.*Portmates wasn't found/s);
  assert.equal(noted(), "");
});

test("a shell that ends or hangs doesn't keep the projects from starting", async (t) => {
  const { root, open, login, noted, log, home } = setUp(t);
  const ends = program(join(root, "ends"), "exit 0");
  const hangs = program(join(root, "hangs"), "exec sleep 600");
  for (const shell of [ends, hangs]) {
    const item = open({ shell, shellSeconds: 0.3 });
    await item.install();
    assert.equal(await item.check(), "no shell");
    assert.equal(login(shell), 0);
    assert.match(readFileSync(log, "utf8"), /^Your shell \(.*\) didn't start.*\nFinished\.\n$/);
  }
  assert.equal(noted().split("\n").length, 3);
  assert.deepEqual(readdirSync(home).sort(), ["login.log", ITEM_NAME]);
});

test("problems: missing, changed, turned off, not run, and left behind", async (t) => {
  const { item, open, plist, script, launchctl, log } = setUp(t);
  const said = async (which = item, marked = ["shop"]) => (await which.problems(marked)).join("\n");
  assert.equal(await said(item, []), "");
  assert.match(await said(), /item is missing\. .*`portmates autostart on shop`/);

  await item.install();
  assert.match(await said(item, []), /still there\. Delete it: .*com\.portmates\.login\.plist$/);
  writeFileSync(script, `${readFileSync(script, "utf8")}\n`);
  assert.match(await said(), /was changed, or is another version's/);
  rmSync(script);
  assert.match(await said(), /portmates-login is missing/);
  await item.install();
  // Another copy of Portmates or of Node doesn't make it stale.
  assert.equal(await said(open({ nodes: ["/other/node"], cli: "/other/cli.js" })), "");

  const [uid, listed] = [process.getuid?.(), (state: string) => `echo '"${LABEL}" => ${state}'`];
  program(launchctl, `[ "$*" = "print-disabled gui/${uid}" ] || exit 1`, listed("disabled"));
  assert.match(await said(), new RegExp(`turned off\\..*launchctl enable gui/${uid}/${LABEL}`));
  program(launchctl, listed("enabled"));
  assert.equal(await said(), "");

  const restarted = open({ bootedAt: Date.now() + 1000 });
  assert.match(await said(restarted), /hasn't run since this Mac was restarted/);
  writeFileSync(log, `${FINISHED}\n`);
  const soon = new Date(Date.now() + 2000);
  utimesSync(log, soon, soon);
  assert.equal(await said(restarted), "");
  utimesSync(plist, 1, 1);
  assert.equal(await said(restarted), "");
});

test("a login item of another Portmates folder is left alone", async (t) => {
  const { item, open, plist, root } = setUp(t);
  await item.install();
  const before = readFileSync(plist, "utf8");
  process.env.PORTMATES_HOME = join(root, "trial");
  mkdirSync(process.env.PORTMATES_HOME);
  const other = open();
  await assert.rejects(other.install(), /Nothing was changed.*another Portmates folder/s);
  await other.remove();
  assert.equal(readFileSync(plist, "utf8"), before);
  assert.deepEqual(await other.problems([]), []);
  assert.match((await other.problems(["shop"])).join(), /for another Portmates folder/);
});
