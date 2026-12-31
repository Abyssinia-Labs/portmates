/** Local branches whose work is all in the main branch. Nothing here connects to a remote. */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { exists, findGit, isMissing } from "../config.ts";
import { type Ask, findMainBranch, isSquashedInto, MAIN_NAMES, openGit } from "../finished.ts";
import { openChanges } from "./git.ts";
import type { Branch } from "./kept.ts";

const REST_MS = 2 * 24 * 3600_000;
/** For comparing all branches with the main one. Those that are left wait for the next day. */
const TIME_LIMIT_MS = 120_000;
/** How many are compared side by side. */
const AT_ONCE = 4;

interface Listed extends Branch {
  /** It is checked out somewhere, or only another name for one. */
  isInUse: boolean;
}

async function listBranches(ask: Ask): Promise<Listed[]> {
  const fields = ["objectname", "worktreepath", "symref", "upstream:remotename"];
  const format = ["refname", ...fields, "upstream:remoteref"].map((field) => `%(${field})`);
  const { text } = await ask(["for-each-ref", `--format=${format.join("%00")}`, "refs/heads"]);
  return text.split("\n").flatMap((line): Listed[] => {
    const [ref = "", commit = "", worktree, symref, remote, merge, ...others] = line.split("\0");
    if (merge === undefined || others.length > 0) return [];
    return [
      {
        name: ref.slice("refs/heads/".length),
        commit,
        isInUse: worktree !== "" || symref !== "",
        ...(remote && merge && { remote, merge }),
      },
    ];
  });
}

/** Those of the repository at `top` that can go: their work is in main, and they rested. */
export async function mergedBranches(
  top: string,
  {
    now = Date.now(),
    limit = TIME_LIMIT_MS,
    signal: stop,
  }: { now?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<Branch[]> {
  const timeout = AbortSignal.timeout(limit);
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
  const git = await findGit(top);
  if (!git) return [];
  const ask = await openGit(top, signal);
  const main = await findMainBranch(ask);
  if (!main) return [];
  const merged = await ask(["for-each-ref", "--format=%(refname)", `--merged=${main.ref}`, HEADS]);
  const isMerged = new Set(merged.text.split("\n"));
  const waiting = (await listBranches(ask)).filter(
    ({ name, isInUse }) => !isInUse && name !== main.name && !MAIN_NAMES.includes(name),
  );
  const found = new Set<Branch>();
  const all = [...waiting];
  const lookOn = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      try {
        const isIn =
          isMerged.has(`${HEADS}/${next.name}`) ||
          (await isSquashedInto(ask, next.commit, main.ref));
        if (isIn && (await hasRested(git.gitDir, next.name, now))) found.add(next);
      } catch {
        // It can't be told, or there was no time for it.
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lookOn));
  return all.filter((branch) => found.has(branch)).map(({ isInUse: _, ...branch }) => branch);
}

const HEADS = "refs/heads";

/** Whether the branch wasn't made or moved lately. Git notes that, or else its file says it. */
async function hasRested(gitDir: string, name: string, now: number): Promise<boolean> {
  const log = await readFile(join(gitDir, "logs", HEADS, name), "utf8").catch((error) => {
    if (isMissing(error)) return "";
    throw error;
  });
  const last = log.trimEnd().split("\n").at(-1) ?? "";
  const seconds = /> (\d+) [+-]\d{4}(\t|$)/.exec(last)?.[1];
  if (seconds !== undefined) return now - Number(seconds) * 1000 >= REST_MS;
  try {
    return now - (await stat(join(gitDir, HEADS, name))).mtimeMs >= REST_MS;
  } catch (error) {
    if (!isMissing(error)) throw error;
    // Git packed it, which it does with old ones. Its newer way to store them has no such files.
    return !(await exists(join(gitDir, "reftable")));
  }
}

/**
 * Deletes those of these that are still at the same commit and not checked out. Returns the
 * ones that are gone. Git itself refuses one that is being rebased.
 */
export async function deleteBranches(top: string, branches: Branch[]): Promise<Branch[]> {
  if (branches.length === 0) return [];
  const list = async () => listBranches(await openGit(top, AbortSignal.timeout(30_000)));
  const before = new Map((await list()).map((branch) => [branch.name, branch]));
  const going = branches.filter(({ name, commit }) => {
    const now = before.get(name);
    return now !== undefined && now.commit === commit && !now.isInUse;
  });
  if (going.length === 0) return [];
  const change = await openChanges(top);
  // It goes on after one that it refuses, so what is left says how that went.
  await change(["branch", "-D", "--", ...going.map(({ name }) => name)]).catch(() => {});
  const left = new Set((await list()).map(({ name }) => name));
  return going.filter(({ name }) => !left.has(name));
}

/** Makes the branch again. False when there is one with that name by now. */
export async function returnBranch(top: string, branch: Branch): Promise<boolean> {
  const { name, commit, remote, merge } = branch;
  const there = await listBranches(await openGit(top, AbortSignal.timeout(30_000)));
  if (there.some((other) => other.name === name)) return false;
  const change = await openChanges(top);
  await change(["branch", "--no-track", "--", name, commit]);
  if (remote !== undefined && merge !== undefined) {
    await change(["config", `branch.${name}.remote`, remote]);
    await change(["config", `branch.${name}.merge`, merge]);
  }
  return true;
}
