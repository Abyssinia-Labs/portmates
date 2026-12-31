import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cleanUp, decide, preview, restoreWorktree } from "../../src/clean-up/index.ts";
import { type KeptWorktree, readKept } from "../../src/clean-up/kept.ts";
import { readReports, writeMark } from "../../src/clean-up/records.ts";
import { whoIsLeft } from "../../src/clean-up/worktrees.ts";
import type { ProcessInfo } from "../../src/processes.ts";
import { commit } from "../finished/helpers.ts";
import { git } from "../registry/helpers.ts";
import { readGit, yard } from "./helpers.ts";

const kindOf = async (y: Awaited<ReturnType<typeof yard>>, name: string) => {
  const { judged } = await preview(y.host, y.repository);
  const found = judged.find(({ worktree }) => worktree.name === `shop-${name}`);
  assert.ok(found, name);
  return found.verdict;
};

const text = (...path: string[]) => readFileSync(join(...path), "utf8");

test("a person is asked about unsaved files after a week, and about commits after two", async (t) => {
  const y = await yard(t);
  const unsaved = y.worktree("unsaved");
  writeFileSync(join(unsaved, "note.txt"), "note\n");
  const ahead = y.worktree("ahead");
  commit(ahead, "ahead.txt", "ahead\n");
  await y.age("unsaved", 5);
  await y.age("ahead", 10);
  assert.equal((await kindOf(y, "unsaved")).kind, "stays");
  assert.equal((await kindOf(y, "ahead")).kind, "stays");
  await y.age("unsaved", 8);
  await y.age("ahead", 15);
  const report = await cleanUp(y.host, y.repository);
  assert.equal(report.worktrees, 0);
  assert.deepEqual(
    report.needs.map(({ name, unsaved, missing }) => [name, unsaved, missing]).toSorted(),
    [
      ["shop-ahead", [], 1],
      ["shop-unsaved", [{ path: "note.txt", how: "new" }], 0],
    ],
  );
  // Whoever says so isn't asked again.
  await writeMark({ dir: ahead, quiet: true });
  const needs = (await readReports()).get(y.shop)?.needs ?? [];
  assert.deepEqual(
    needs.map(({ name }) => name),
    ["shop-unsaved"],
  );
});

test("keeping what is unsaved cleans up, and all of it comes back", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("mess");
  writeFileSync(join(dir, "list.txt"), "changed\n");
  commit(y.shop, "other.txt", "other\n");
  writeFileSync(join(dir, "new file.txt"), "new\n");
  mkdirSync(join(dir, "deep"));
  writeFileSync(join(dir, "deep", "added.txt"), "added\n");
  git(dir, "add", "deep/added.txt");
  await y.age("mess", 8);
  const { needs } = await cleanUp(y.host, y.repository);
  const [shown] = needs;
  assert.ok(shown);

  // Something else was changed since a person saw it.
  writeFileSync(join(dir, "later.txt"), "later\n");
  await assert.rejects(
    decide(y.host, y.repository, shown, { kind: "keep" }),
    /shop-mess was kept, because something in it changed/,
  );
  assert.equal(text(dir, "list.txt"), "changed\n");
  rmSync(join(dir, "later.txt"));

  await decide(y.host, y.repository, shown, { kind: "keep" });
  assert.equal(existsSync(dir), false);
  assert.deepEqual((await readReports()).get(y.shop)?.needs, []);
  const [item] = (await readKept()) as [KeptWorktree];
  await restoreWorktree(y.host, item);
  assert.equal(text(dir, "list.txt"), "changed\n");
  assert.equal(text(dir, "new file.txt"), "new\n");
  assert.equal(text(dir, "deep", "added.txt"), "added\n");
});

test("a file that was deleted and not committed is gone again when it comes back", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("gone");
  rmSync(join(dir, "list.txt"));
  await y.age("gone", 8);
  const { needs } = await cleanUp(y.host, y.repository);
  assert.deepEqual(needs[0]?.unsaved, [{ path: "list.txt", how: "deleted" }]);
  await decide(y.host, y.repository, needs[0], { kind: "keep" });
  const [item] = (await readKept()) as [KeptWorktree];
  await restoreWorktree(y.host, item);
  assert.equal(existsSync(join(dir, "list.txt")), false);
});

test("commits that aren't in main stay on their branch", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("ahead");
  commit(dir, "ahead.txt", "ahead\n");
  const head = readGit(dir, "rev-parse", "HEAD");
  const loose = y.worktree("loose", "--detach");
  commit(loose, "loose.txt", "loose\n");
  for (const name of ["ahead", "loose"]) await y.age(name, 15);
  const { needs } = await cleanUp(y.host, y.repository);
  const of = (name: string) => {
    const found = needs.find((one) => one.name === name);
    assert.ok(found, name);
    return found;
  };
  await decide(y.host, y.repository, of("shop-ahead"), { kind: "keep" });
  assert.equal(existsSync(dir), false);
  assert.equal(y.read("rev-parse", "ahead"), head);
  // Nothing would lead to these after a week.
  await assert.rejects(
    decide(y.host, y.repository, of("shop-loose"), { kind: "keep" }),
    /its commits are on no branch/,
  );
  assert.ok(existsSync(loose));
});

test("a program was left running when what started it has ended", async () => {
  const info = (pid: number, parent: number): ProcessInfo => ({
    pid,
    parent,
    group: pid,
    user: process.getuid?.() ?? 0,
    zombie: false,
    startedAt: pid * 1000,
    command: `p${pid}`,
  });
  // 10 was left with its child 11. 20 is a shell in a terminal, and 21 runs in it.
  const all = [info(10, 1), info(11, 10), info(20, 5), info(21, 20), info(5, 1)];
  const found = [10, 11, 20, 21].map((pid) => ({ pid, name: `p${pid}`, isSure: true }));
  const { left, others } = await whoIsLeft(found, new Set(), all);
  assert.deepEqual(
    left.map(({ pid }) => pid),
    [10, 11],
  );
  assert.deepEqual(
    others.map(({ pid }) => pid),
    [20, 21],
  );
  const mine = await whoIsLeft(found, new Set([11]), all);
  assert.deepEqual(mine.left, []);
});

test("programs that were left running are stopped, and only those", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("left");
  await y.age("left", 3);
  // The shell ends at once, and leaves the program behind.
  const shell = spawn("/bin/sh", ["-c", "/bin/sleep 300 >/dev/null 2>&1 & echo $!"], { cwd: dir });
  let said = "";
  shell.stdout.setEncoding("utf8").on("data", (more) => {
    said += more;
  });
  await new Promise((resolve) => shell.once("close", resolve));
  const pid = Number(said);
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  });
  const { needs } = await cleanUp(y.host, y.repository);
  const [shown] = needs;
  assert.deepEqual(
    shown?.programs.map((one) => [one.pid, one.name]),
    [[pid, "sleep"]],
  );
  assert.ok(shown);
  await decide(y.host, y.repository, shown, { kind: "stop", programs: shown.programs });
  assert.throws(() => process.kill(pid, 0));
  assert.equal(existsSync(dir), false);
});
