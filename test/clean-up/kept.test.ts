import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cleanUp, preview, restoreWorktree } from "../../src/clean-up/index.ts";
import { dropExpired, type KeptWorktree, readKept } from "../../src/clean-up/kept.ts";
import { writeMark } from "../../src/clean-up/records.ts";
import { commit } from "../finished/helpers.ts";
import { git } from "../registry/helpers.ts";
import { DAY, readGit, yard } from "./helpers.ts";

const kindOf = async (y: Awaited<ReturnType<typeof yard>>, name: string) => {
  const { judged } = await preview(y.host, y.repository);
  const found = judged.find(({ worktree }) => worktree.name === `shop-${name}`);
  assert.ok(found, name);
  return found.verdict;
};

test("what was merged at the remote shows after fetching", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("remote");
  commit(dir, "r.txt", "r\n");
  git(dir, "push", "-q", "-u", "origin", "remote");
  git(y.remote, "update-ref", "refs/heads/main", "refs/heads/remote");
  await y.age("remote", 3);
  assert.equal((await kindOf(y, "remote")).kind, "stays");
  const report = await cleanUp(y.host, y.repository, { fetches: true });
  assert.deepEqual(report.problems, []);
  assert.equal(report.worktrees, 1);

  git(y.shop, "remote", "set-url", "origin", join(y.root, "nowhere.git"));
  const offline = await cleanUp(y.host, y.repository, { fetches: true });
  assert.match(offline.problems[0] ?? "", /^shop went by what was fetched last, because fetching/);
});

test("only what a person was shown goes", async (t) => {
  const y = await yard(t);
  const [one, two] = [y.worktree("one"), y.worktree("two")];
  for (const name of ["one", "two"]) await y.age(name, 3);
  const report = await cleanUp(y.host, y.repository, { only: { dirs: [one], branches: [] } });
  assert.equal(report.worktrees, 1);
  assert.equal(existsSync(one), false);
  assert.ok(existsSync(two));
});

test("one whose window is open stays, with all of its files", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("window");
  await y.age("window", 3);
  await y.host.registry.ensure(dir);
  await writeMark({ dir, done: { commit: readGit(dir, "rev-parse", "HEAD"), at: 1 } });
  y.open.add("shop-window");
  const report = await cleanUp(y.host, y.repository);
  assert.match(report.problems[0] ?? "", /its window is still open/);
  assert.ok(existsSync(dir));
  assert.deepEqual(y.forgotten, []);
  y.open.clear();
  await cleanUp(y.host, y.repository);
  assert.deepEqual(y.forgotten, ["shop-window"]);
});

test("nothing comes back over something else", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("taken");
  await y.age("taken", 3);
  await cleanUp(y.host, y.repository);
  const [item] = (await readKept()) as [KeptWorktree];
  mkdirSync(dir);
  await assert.rejects(restoreWorktree(y.host, item), /there is something in its place/);
  rmSync(dir, { recursive: true });
  // The branch was made again, and has more by now.
  git(y.shop, "switch", "-q", "-c", "taken");
  commit(y.shop, "more.txt", "more\n");
  const said = await restoreWorktree(y.host, item);
  assert.match(said[0] ?? "", /Its branch taken is somewhere else by now/);
  assert.equal(readGit(dir, "rev-parse", "HEAD"), item.commit);
});

test("what was kept goes after 7 days", async (t) => {
  const y = await yard(t);
  y.worktree("old");
  await y.age("old", 3);
  await cleanUp(y.host, y.repository);
  assert.equal((await readKept()).length, 1);
  await dropExpired(Date.now() + 6 * DAY);
  assert.equal((await readKept()).length, 1);
  assert.notEqual(y.read("for-each-ref", "refs/portmates"), "");
  await dropExpired(Date.now() + 7 * DAY + 1000);
  assert.equal((await readKept()).length, 0);
  assert.equal(y.read("for-each-ref", "refs/portmates"), "");
});

test("git settings of only that worktree don't keep it, and come back with it", async (t) => {
  const y = await yard(t);
  const dir = y.worktree("app");
  // Some apps write this into each worktree that they make.
  git(y.shop, "config", "extensions.worktreeConfig", "true");
  git(dir, "config", "--worktree", "core.untrackedCache", "true");
  git(dir, "config", "--worktree", "user.email", "app@example.com");
  await y.age("app", 3);
  await cleanUp(y.host, y.repository);
  assert.equal(existsSync(dir), false);
  const [item] = (await readKept()) as KeptWorktree[];
  assert.ok(item);
  await restoreWorktree(y.host, item);
  assert.equal(readGit(dir, "config", "--worktree", "user.email"), "app@example.com");
  assert.equal(readGit(dir, "config", "core.untrackedCache"), "true");
  assert.equal(readGit(dir, "status", "--porcelain"), "");
});
