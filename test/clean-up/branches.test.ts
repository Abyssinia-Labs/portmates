import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deleteBranches, mergedBranches } from "../../src/clean-up/branches.ts";
import { cleanUp, restoreBranches } from "../../src/clean-up/index.ts";
import { type KeptBranches, readKept } from "../../src/clean-up/kept.ts";
import { commit } from "../finished/helpers.ts";
import { git } from "../registry/helpers.ts";
import { DAY, yard } from "./helpers.ts";

test("merged local branches go, and come back together or one by one", async (t) => {
  const y = await yard(t);
  const at = (name: string, days: number) => {
    const log = join(y.shop, ".git", "logs", "refs", "heads", name);
    const seconds = Math.floor((Date.now() - days * DAY) / 1000);
    writeFileSync(log, readFileSync(log, "utf8").replace(/> \d+ /g, `> ${seconds} `));
  };
  for (const name of ["old", "feature/deep", "young", "master"]) git(y.shop, "branch", name);
  git(y.shop, "switch", "-q", "-c", "ahead");
  commit(y.shop, "ahead.txt", "ahead\n");
  git(y.shop, "switch", "-q", "-c", "open");
  git(y.shop, "reset", "-q", "--hard", "main");
  for (const name of ["old", "feature/deep", "master", "ahead", "open", "main"]) at(name, 3);
  git(y.shop, "config", "branch.old.remote", "origin");
  git(y.shop, "config", "branch.old.merge", "refs/heads/old");

  const names = (await mergedBranches(y.shop)).map(({ name }) => name);
  assert.deepEqual(names.toSorted(), ["feature/deep", "old"]);
  const report = await cleanUp(y.host, y.repository);
  assert.equal(report.branches, 2);
  assert.deepEqual(y.branches(), ["ahead", "main", "master", "open", "young"]);

  const [item] = (await readKept()) as [KeptBranches];
  git(y.shop, "branch", "feature/deep");
  assert.deepEqual(await restoreBranches(item, "old"), []);
  assert.equal(y.read("config", "branch.old.merge"), "refs/heads/old");
  const [rest] = (await readKept()) as [KeptBranches];
  assert.deepEqual(
    rest.branches.map(({ name }) => name),
    ["feature/deep"],
  );
  assert.deepEqual(await restoreBranches(rest), ["feature/deep"]);
});

test("a branch that moved since it was looked at stays", async (t) => {
  const y = await yard(t);
  git(y.shop, "branch", "moved");
  const before = y.read("rev-parse", "main");
  commit(y.shop, "next.txt", "next\n");
  git(y.shop, "branch", "-f", "moved", "main");
  assert.deepEqual(await deleteBranches(y.shop, [{ name: "moved", commit: before }]), []);
  assert.ok(y.branches().includes("moved"));
});
