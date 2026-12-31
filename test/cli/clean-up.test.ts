import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isDue, noteDay } from "../../src/clean-up/daily.ts";
import { readMarks } from "../../src/clean-up/records.ts";
import type { Context } from "../../src/commands/context.ts";
import { yard } from "../clean-up/helpers.ts";
import { commit } from "../finished/helpers.ts";
import { git, repository } from "../registry/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

async function setUp(t: TestContext, overrides: Partial<Context> = {}) {
  const y = await yard(t);
  const tools = fake(y.shop, { ...proxyOn3000, ...overrides });
  /** A worktree whose work is in main, last used this many days ago. */
  const finished = async (name: string, days = 3) => {
    const dir = y.worktree(name);
    await y.age(name, days);
    return dir;
  };
  const cleanUpOf = async (name: string) =>
    (await tools.context.registry.read()).checkouts.find((one) => one.name === name)?.cleanUp;
  return { ...y, ...tools, finished, cleanUpOf };
}

test("setup turns clean-up on and off, and only then macOS runs it", async (t) => {
  const { portmates, calls, cleanUpOf } = await setUp(t);
  assert.match((await portmates("setup")).out, /Finished +worktrees stay until you delete them/);
  const on = await portmates("setup", "shop", "--clean-up", "on");
  assert.deepEqual([on.code, on.err], [0, ""]);
  assert.match(on.out, /^The finished worktrees of shop are cleaned up once a day, at 9:00/);
  assert.equal(await cleanUpOf("shop"), true);
  assert.deepEqual(calls, ["install daily item"]);
  assert.match((await portmates("setup")).out, /Finished +worktrees are cleaned up once a day/);
  const { projects } = JSON.parse((await portmates("list", "--json")).out);
  assert.equal(projects[0].cleanUp, true);

  const off = await portmates("setup", "--clean-up", "off");
  assert.match(off.out, /^The finished worktrees of shop stay where they are/);
  assert.equal(await cleanUpOf("shop"), undefined);
  assert.deepEqual(calls, ["install daily item", "remove daily item"]);
});

test("clean-up is chosen on the main checkout, of a repository", async (t) => {
  const { portmates, context, worktree, root, calls } = await setUp(t);
  context.cwd = worktree("fix");
  const inWorktree = await portmates("setup", "--clean-up", "on");
  assert.equal(inWorktree.code, 1);
  assert.match(inWorktree.err, /is a worktree.*\bportmates setup shop --clean-up on/s);
  context.cwd = root;
  assert.match((await portmates("setup", "--clean-up", "on")).err, /isn't in a git repository/);
  assert.equal((await portmates("setup", "--clean-up", "maybe")).code, 2);
  assert.deepEqual(calls, []);
});

test("what may keep macOS from running it is said, and doctor finds it", async (t) => {
  const dailyItem = {
    install: async () => ["It is turned off."],
    remove: async () => {},
    problems: async (isNeeded: boolean) => (isNeeded ? ["It is turned off."] : []),
    check: async () => "yes" as const,
  };
  const { portmates } = await setUp(t, { dailyItem });
  assert.doesNotMatch((await portmates("doctor")).out, /turned off/);
  const { code, err } = await portmates("setup", "--clean-up", "on");
  assert.deepEqual([code, err], [0, "It is turned off.\n"]);
  assert.match((await portmates("doctor")).out, /- It is turned off\./);
});

test("clean-up run only touches projects where it was chosen", async (t) => {
  const { portmates, finished, root, context } = await setUp(t);
  const dir = await finished("fix");
  const other = repository(root, "other");
  await context.registry.ensure(other);
  const none = await portmates("clean-up", "run");
  assert.deepEqual([none.code, /No project is cleaned up by itself/.test(none.out)], [0, true]);
  assert.ok(existsSync(dir));

  await portmates("setup", "other", "--clean-up", "on");
  await portmates("clean-up", "run");
  assert.ok(existsSync(dir));

  await portmates("setup", "shop", "--clean-up", "on");
  const { code, out, err } = await portmates("clean-up", "run");
  assert.deepEqual([code, err], [0, ""]);
  assert.match(
    out,
    /^other: Nothing had to be cleaned up\.\nshop: Cleaned up 1 worktree and 1 branch/,
  );
  assert.equal(existsSync(dir), false);

  const shown = (await portmates("clean-up")).out;
  assert.match(shown, /shop is cleaned up once a day\. Last time today at \d+:\d\d: cleaned up 1/);
  assert.match(
    shown,
    /You can bring these back:\n +shop-fix +until \w+ \d+ +portmates restore shop-fix/,
  );
  assert.equal((await portmates("clean-up", "now")).code, 2);
});

test("the daily run happens once a day, and shows who needs a person", async (t) => {
  const { portmates, finished, age, calls } = await setUp(t);
  await portmates("setup", "--clean-up", "on");
  const dir = await finished("fix");
  const mess = await finished("mess");
  writeFileSync(join(mess, "note.txt"), "note\n");
  await age("mess", 8);
  await noteDay();
  assert.deepEqual(await portmates("clean-up", "run", "--daily"), { code: 0, out: "", err: "" });
  assert.ok(existsSync(dir));

  await portmates("setup", "--clean-up", "off");
  const { code, out } = await portmates("clean-up", "run");
  assert.deepEqual([code, existsSync(dir)], [0, true]);
  assert.match(out, /No project/);
  assert.equal(calls.at(-1), "remove daily item");

  await portmates("setup", "--clean-up", "on");
  assert.match((await portmates("clean-up", "run")).out, /shop-mess needs you: 1 unsaved file/);
  assert.match(
    (await portmates("clean-up")).out,
    /This one needs you.*\n +shop-mess +1 unsaved file/,
  );
  assert.equal(await isDue(), false);
});

test("a problem at the remote is said, and what was fetched last still counts", async (t) => {
  const { portmates, finished, shop, root } = await setUp(t);
  const dir = await finished("fix");
  git(shop, "remote", "set-url", "origin", join(root, "nowhere"));
  await portmates("setup", "--clean-up", "on");
  const { code, out, err } = await portmates("clean-up", "run");
  assert.equal(code, 1);
  assert.match(err, /shop went by what was fetched last, because fetching failed/);
  assert.match(out, /Cleaned up 1 worktree/);
  assert.equal(existsSync(dir), false);
});

test("done: nothing happens where clean-up is off, or outside a worktree", async (t) => {
  const { portmates, context, worktree, root, running, calls } = await setUp(t);
  assert.match((await portmates("done")).err, /it is a main checkout, which always stays/);
  const dir = worktree("fix");
  context.cwd = dir;
  await context.registry.ensure(dir);
  running.add("shop-fix");
  const { code, out } = await portmates("done");
  assert.equal(code, 0);
  assert.match(
    out,
    /^Clean-up is off for shop, so nothing was deleted\..*\nportmates setup shop --clean-up on\n$/,
  );
  assert.deepEqual(calls, []);
  context.cwd = root;
  assert.equal((await portmates("done")).code, 1);
});

test("done has a worktree go at the next clean-up, once no program is in it", async (t) => {
  const { portmates, context, shop, worktree, running, calls, branches } = await setUp(t, {
    stopProject: async ({ name }) => {
      calls.push(`stopProject ${name}`);
      running.delete(name);
    },
  });
  await portmates("setup", "--clean-up", "on");
  const dir = worktree("fix");
  writeFileSync(join(shop, ".git", "info", "exclude"), ".env.local\n");
  writeFileSync(join(dir, ".env.local"), "KEY=other\n");
  await context.registry.ensure(dir);
  running.add("shop-fix");
  context.cwd = dir;
  const { code, out, err } = await portmates("done");
  assert.deepEqual([code, err], [0, ""], out);
  assert.match(out, /^Stopped shop-fix’s dev server\.\nshop-fix is done: its work is in main/);
  assert.match(out, /Its \.env\.local is kept for 7 days\. .*portmates restore shop-fix/);
  assert.ok(calls.includes("stopProject shop-fix"));
  assert.equal((await readMarks()).size, 1);
  assert.ok(existsSync(dir), "an agent may still work in it");

  context.cwd = join(dir, "..", "shop");
  assert.match((await portmates("clean-up", "run")).out, /Cleaned up 1 worktree and 1 branch/);
  assert.equal(existsSync(dir), false);
  assert.ok(!branches().includes("fix"));

  assert.match((await portmates("restore")).out, /^ {2}shop-fix +until/);
  const back = await portmates("restore", "shop-fix");
  assert.equal(back.code, 0, back.err);
  assert.match(back.out, /^shop-fix is back in .*, at [0-9a-f]{8}, with its \.env\.local\./);
  assert.match(back.out, /Install its packages before you start it/);
  assert.equal(readFileSync(join(dir, ".env.local"), "utf8"), "KEY=other\n");
  assert.ok(branches().includes("fix"));
  assert.match((await portmates("restore")).out, /Nothing was cleaned up/);
});

test("done says what would be lost, and marks nothing", async (t) => {
  const { portmates, context, worktree } = await setUp(t);
  await portmates("setup", "--clean-up", "on");
  const dir = worktree("fix");
  commit(dir, "ahead.txt", "ahead\n");
  writeFileSync(join(dir, "note.txt"), "note\n");
  writeFileSync(join(dir, "list.txt"), "changed\n");
  context.cwd = dir;
  const { code, out } = await portmates("done");
  assert.equal(code, 1);
  assert.match(out, /^shop-fix can’t go yet:\n/);
  assert.match(out, /note\.txt isn’t in git/);
  assert.match(out, /list\.txt has changes that aren’t committed/);
  assert.match(out, /Commits +1 isn’t in main yet/);
  assert.match(
    out,
    /Commit or delete the files and merge its work\. Then run portmates done again/,
  );
  assert.equal((await readMarks()).size, 0);
});

test("done names programs that were left running, and not who asks", async (t) => {
  const { portmates, context, worktree } = await setUp(t);
  await portmates("setup", "--clean-up", "on");
  const dir = worktree("fix");
  // This one has a parent that runs, as an agent's own tools have.
  const own = spawn("/bin/sleep", ["300"], { cwd: dir, stdio: "ignore" });
  t.after(() => own.kill());
  await new Promise((resolve) => own.once("spawn", resolve));
  context.cwd = dir;
  assert.equal((await portmates("done")).code, 0);

  const shell = spawn("/bin/sh", ["-c", "/bin/sleep 300 >/dev/null 2>&1 & echo $!"], { cwd: dir });
  let said = "";
  shell.stdout.setEncoding("utf8").on("data", (more) => {
    said += more;
  });
  await new Promise((resolve) => shell.once("close", resolve));
  const pid = Number(said);
  t.after(() => process.kill(pid, "SIGKILL"));
  const { code, out } = await portmates("done");
  assert.equal(code, 1);
  assert.match(
    out,
    new RegExp(`Running +sleep, process ${pid}, was started here and left running`),
  );
  assert.match(out, /Its commits are all in main\. Stop that program if it is yours\./);

  // With an unsaved file as well, both are said at once.
  writeFileSync(join(dir, "note.txt"), "note\n");
  const both = (await portmates("done")).out;
  assert.match(both, /Unsaved +note\.txt isn’t in git\n +Running +sleep, process/);
  assert.match(both, /Commit or delete the file and stop that program if it is yours\./);
});

test("restore brings back one branch, and says what it doesn't know", async (t) => {
  const { portmates, finished, shop, branches } = await setUp(t);
  await portmates("setup", "--clean-up", "on");
  await finished("fix");
  git(shop, "branch", "old");
  const log = join(shop, ".git", "logs", "refs", "heads", "old");
  const seconds = Math.floor(Date.now() / 1000) - 3 * 24 * 3600;
  writeFileSync(log, readFileSync(log, "utf8").replace(/> \d+ /g, `> ${seconds} `));
  await portmates("clean-up", "run");
  assert.ok(!branches().includes("old"));
  assert.match((await portmates("restore")).out, /1 branch of shop +until .* --branch <name>/);
  assert.match((await portmates("restore", "shop", "--branch", "old")).out, /^old is back, at/);
  assert.ok(branches().includes("old"));
  assert.match((await portmates("restore", "shop", "--branch", "x")).err, /No branch "x" of shop/);
  assert.match(
    (await portmates("restore", "nope")).err,
    /Nothing called "nope".*There is shop-fix/,
  );
  assert.equal((await portmates("restore", "--branch", "x")).code, 2);
});

test("clean-up stays set up until nothing can be brought back", async (t) => {
  const { portmates, finished, calls } = await setUp(t);
  await portmates("setup", "--clean-up", "on");
  await finished("fix");
  await portmates("clean-up", "run");
  await portmates("setup", "--clean-up", "off");
  assert.ok(!calls.includes("remove daily item"), "what is kept still has to be deleted in time");
  await portmates("restore", "shop-fix");
  assert.ok(calls.includes("remove daily item"));
});
