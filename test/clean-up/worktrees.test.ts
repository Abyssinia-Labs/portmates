import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cleanUp, preview, restoreWorktree } from "../../src/clean-up/index.ts";
import { filesDir, type KeptWorktree, readKept } from "../../src/clean-up/kept.ts";
import { writeMark } from "../../src/clean-up/records.ts";
import { listWorktrees } from "../../src/clean-up/worktrees.ts";
import { cleanUpDir } from "../../src/paths.ts";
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

test("a finished worktree goes with its branch, and comes back as it was", async (t) => {
  const y = await yard(t);
  commit(y.shop, ".gitignore", "node_modules\n.env.local\ndata\n");
  writeFileSync(join(y.shop, ".env.local"), "KEY=main\n");
  const dir = y.worktree("fix");
  commit(dir, "fix.txt", "fixed\n");
  git(dir, "push", "-q", "-u", "origin", "fix");
  git(y.shop, "merge", "-q", "fix");
  git(y.shop, "push", "-q");
  writeFileSync(join(dir, ".env.local"), "KEY=own\n", { mode: 0o600 });
  mkdirSync(join(dir, "data", "node_modules"), { recursive: true });
  writeFileSync(join(dir, "data", "rows.db"), "rows");
  writeFileSync(join(dir, "data", "node_modules", "x.js"), "x");
  symlinkSync("rows.db", join(dir, "data", "latest"));
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "node_modules", "x.js"), "x");
  await y.host.registry.ensure(dir);
  const head = readGit(dir, "rev-parse", "HEAD");
  await y.age("fix", 3);
  // Portmates only knows it since just now.
  assert.deepEqual(await kindOf(y, "fix"), {
    kind: "stays",
    why: "it was used in the last 2 days",
  });
  await y.host.registry.remove("shop-fix");

  const report = await cleanUp(y.host, y.repository);
  assert.deepEqual(report.problems, []);
  assert.equal(report.worktrees, 1);
  assert.equal(report.branches, 1);
  assert.equal(existsSync(dir), false);
  assert.deepEqual(y.branches(), ["main"]);
  assert.equal(y.read("ls-remote", "--heads", "origin", "fix").includes(head), true);
  assert.equal(text(y.shop, ".env.local"), "KEY=main\n");

  const [item] = (await readKept()) as [KeptWorktree];
  assert.equal(item.name, "shop-fix");
  assert.equal(item.commit, head);
  assert.deepEqual(item.own.toSorted(), [".env.local", "data"]);
  assert.equal(statSync(cleanUpDir()).mode & 0o777, 0o700);
  assert.equal(statSync(join(filesDir(item), ".env.local")).mode & 0o777, 0o600);
  assert.equal(existsSync(join(filesDir(item), "data", "node_modules")), false);

  assert.deepEqual(await restoreWorktree(y.host, item), []);
  assert.equal(readGit(dir, "rev-parse", "HEAD"), head);
  assert.equal(readGit(dir, "branch", "--show-current"), "fix");
  assert.equal(readGit(dir, "rev-parse", "--abbrev-ref", "@{upstream}"), "origin/fix");
  assert.equal(readGit(dir, "status", "--porcelain"), "");
  assert.equal(text(dir, ".env.local"), "KEY=own\n");
  assert.equal(text(dir, "data", "latest"), "rows");
  assert.deepEqual(await readKept(), []);
  assert.equal(y.read("for-each-ref", "refs/portmates"), "");
  // It just came back, so it doesn't go again at once.
  assert.equal((await kindOf(y, "fix")).kind, "stays");
});

test("a squash merge counts while the remote branch is still there", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("squashed");
  commit(dir, "a.txt", "a\n");
  commit(dir, "a.txt", "a\nb\n", "more");
  git(dir, "push", "-q", "-u", "origin", "squashed");
  git(y.shop, "merge", "-q", "--squash", "squashed");
  git(y.shop, "commit", "-q", "-m", "squashed");
  git(y.shop, "push", "-q");
  await y.age("squashed", 3);
  assert.equal((await kindOf(y, "squashed")).kind, "goes");
});

test("what is in use, new, locked or can't be told stays", async (t) => {
  const y = await yard(t);
  y.worktree("fresh");
  const locked = y.worktree("locked");
  git(y.shop, "worktree", "lock", locked);
  const busy = y.worktree("busy");
  y.worktree("nested");
  git(y.shop, "worktree", "add", "-q", "-b", "inner", join(y.root, "nested", "inner"));
  y.worktree("running");
  await y.host.registry.ensure(join(y.root, "running"));
  y.running.add("shop-running");
  for (const name of ["locked", "busy", "nested", "running"]) await y.age(name, 30);
  const program = spawn("/bin/sleep", ["60"], { cwd: busy, stdio: "ignore" });
  t.after(() => program.kill("SIGKILL"));

  const { judged } = await preview(y.host, y.repository);
  const why = new Map(
    judged.map(({ worktree, verdict }) => [
      worktree.name,
      verdict.kind === "stays" ? verdict.why : verdict.kind,
    ]),
  );
  assert.equal(why.get("shop-fresh"), "it was used in the last 2 days");
  assert.equal(why.get("shop-locked"), "git has it locked");
  assert.equal(why.get("shop-busy"), "a program works in it: sleep");
  assert.equal(why.get("shop-running"), "it is running");
  // Its untracked inner worktree is something that isn't committed, to git.
  assert.notEqual(why.get("shop-nested"), "goes");
  const report = await cleanUp(y.host, y.repository);
  assert.equal(report.worktrees, 0);
  for (const name of ["fresh", "locked", "busy", "nested", "running"]) {
    assert.ok(existsSync(join(y.root, name)), name);
  }
});

test("one that is done doesn't rest, until it has another commit", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("done");
  const head = readGit(dir, "rev-parse", "HEAD");
  await writeMark({ dir, done: { commit: head, at: Date.now() } });
  assert.equal((await kindOf(y, "done")).kind, "goes");
  commit(y.shop, "next.txt", "next\n");
  git(y.shop, "push", "-q");
  git(dir, "merge", "-q", "main");
  assert.equal((await kindOf(y, "done")).kind, "stays");
});

test("worktrees that Portmates never saw count, and the main checkout doesn't", async (t) => {
  const y = await yard(t);
  y.worktree("unknown");
  const found = await listWorktrees(y.repository, []);
  assert.deepEqual(
    found.map(({ name }) => name),
    ["shop-unknown"],
  );
});
