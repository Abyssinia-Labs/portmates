/**
 * Cleans up finished worktrees and local branches, and brings them back. Whatever can't be told
 * stays, git deletes the folders and never with force, and everything that goes is kept first.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { exists, findGit, isMissing } from "../config.ts";
import { MAIN_NAMES, openGit } from "../finished.ts";
import { cleanUpDir } from "../paths.ts";
import { listProcesses, signalAll } from "../processes.ts";
import { takeLock } from "../registry.ts";
import { type Checkout, PortmatesError, type Registry } from "../types.ts";
import { deleteFolder, inspectFolder, stays, workingIn } from "../worktree-folder.ts";
import { deleteBranches, mergedBranches, returnBranch } from "./branches.ts";
import { fetchMain, openChanges } from "./git.ts";
import {
  type Branch,
  drop,
  dropExpired,
  filesDir,
  type KeptBranches,
  type KeptItem,
  type KeptWorktree,
  keep,
  keepFiles,
  newId,
  returnFiles,
} from "./kept.ts";
import {
  dropMark,
  dropOldMarks,
  type NeedsYou,
  type Report,
  readMarks,
  readReports,
  writeReport,
} from "./records.ts";
import {
  type Goes,
  type Judged,
  judge,
  judgeAll,
  type LeftProgram,
  listWorktrees,
  type Needs,
  type Repository,
  type Worktree,
} from "./worktrees.ts";

/** What clean-up needs of the rest of Portmates. */
export interface Host {
  registry: Registry;
  isRunning(checkout: Checkout): boolean;
  isWindowOpen(name: string): Promise<boolean>;
  /** Removes the record, the kept output and the browser profile. */
  forget(name: string): Promise<void>;
}

const LOCK_MS = 5_000;

/** One clean-up at a time: two would find each other's work half done. */
async function alone<T>(act: () => Promise<T>): Promise<T> {
  await mkdir(cleanUpDir(), { recursive: true, mode: 0o700 });
  const lock = await takeLock(
    join(cleanUpDir(), "lock"),
    LOCK_MS,
    () => "Another clean-up is under way. Try again when it is through.",
  );
  try {
    return await act();
  } finally {
    await lock.close();
  }
}

/** What a clean-up would do now. It only reads. */
export interface Preview {
  repository: Repository;
  judged: Judged[];
  /** Local branches that can go, besides those of these worktrees. */
  branches: Branch[];
}

export async function preview(
  host: Host,
  repository: Repository,
  signal?: AbortSignal,
): Promise<Preview> {
  const { checkouts } = await host.registry.read();
  const worktrees = await listWorktrees(repository, checkouts);
  const [judged, branches] = await Promise.all([
    judgeAll(worktrees, {
      isRunning: host.isRunning,
      marks: await readMarks(),
      ...(signal && { signal }),
    }),
    mergedBranches(repository.top, { ...(signal && { signal }) }),
  ]);
  return { repository, judged, branches };
}

export interface CleanOptions {
  /** Look up first what was merged at the remote. */
  fetches?: boolean;
  /** Only what a person was shown: these folders, and these branches as they were then. */
  only?: { dirs: string[]; branches: Branch[] };
}

/** Cleans up one project, and notes how that went. Never throws for a part of it. */
export const cleanUp = (
  host: Host,
  repository: Repository,
  options: CleanOptions = {},
): Promise<Report> => alone(() => cleanUpNow(host, repository, options));

async function cleanUpNow(
  host: Host,
  repository: Repository,
  { fetches = false, only }: CleanOptions,
): Promise<Report> {
  const { top, name } = repository;
  const report: Report = {
    top,
    name,
    at: Date.now(),
    worktrees: 0,
    branches: 0,
    freed: 0,
    needs: [],
    problems: [],
  };
  if (fetches) {
    const problem = await refresh(repository);
    if (problem !== null) {
      report.problems.push(
        `${name} went by what was fetched last, because fetching failed: ${problem}`,
      );
    }
  }
  const { checkouts } = await host.registry.read();
  const worktrees = await listWorktrees(repository, checkouts);
  const marks = await readMarks();
  const isRunning = host.isRunning;
  for (const found of await judgeAll(worktrees, { isRunning, marks })) {
    const { worktree, verdict } = found;
    if (verdict.kind === "needs") report.needs.push(needsOf(found));
    if (verdict.kind !== "goes" || (only && !only.dirs.includes(worktree.dir))) continue;
    try {
      // Looking at the others took a while.
      const now = await judge(worktree, { isRunning, mark: marks.get(worktree.dir) ?? null });
      if (now.verdict.kind !== "goes") continue;
      const { freed, hadBranch } = await cleanOne(host, repository, worktree, now.verdict);
      report.worktrees += 1;
      report.freed += freed;
      if (hadBranch) report.branches += 1;
    } catch (error) {
      report.problems.push((error as Error).message);
    }
  }
  try {
    const wanted = only && new Map(only.branches.map((branch) => [branch.name, branch.commit]));
    const merged = (await mergedBranches(top)).filter(
      ({ name, commit }) => !wanted || wanted.get(name) === commit,
    );
    report.branches += await cleanBranches(repository, merged);
  } catch (error) {
    report.problems.push(`The branches of ${name} weren’t cleaned up: ${(error as Error).message}`);
  }
  await writeReport(report);
  await dropOldMarks();
  return report;
}

/** Looks up what was merged, if there is a remote. Returns why that failed, or null. */
export const refresh = async ({ top }: Repository): Promise<string | null> =>
  (await hasRemote(top)) ? fetchMain(top) : null;

async function hasRemote(top: string): Promise<boolean> {
  const ask = await openGit(top, AbortSignal.timeout(10_000));
  return (await ask(["remote"])).text.split("\n").includes("origin");
}

const needsOf = ({ worktree, usedAt, verdict }: Judged): NeedsYou => {
  if (verdict.kind !== "needs") throw new Error("It needs nobody.");
  const { unsaved, missing, programs, branch, main } = verdict;
  const { dir, name } = worktree;
  return { dir, name, usedAt, unsaved, missing, programs, branch, main };
};

interface Extra {
  /** Files that aren't committed, to keep like those that git ignores. */
  unsaved?: { path: string; how: "new" | "changed" | "deleted" }[];
}

/** Where git has the settings that count for only one worktree, in its own folder. */
const SETTINGS = "config.worktree";

/** What cleaning up one worktree came to. */
interface Cleaned {
  freed: number;
  hadBranch: boolean;
}

/** Keeps what is only in it, has git delete its folder, and forgets it. */
async function cleanOne(
  host: Host,
  repository: Repository,
  worktree: Worktree,
  goes: Omit<Goes, "kind" | "isIn"> & { isIn: string | null },
  { unsaved = [] }: Extra = {},
): Promise<Cleaned> {
  const { dir, name, members } = worktree;
  for (const { name: member } of members) {
    // Its sign-ins couldn't be deleted then, and the folder shouldn't go without them.
    if (await host.isWindowOpen(member)) {
      throw new PortmatesError(
        `${member} was kept, because its window is still open. Quit that with Cmd+Q first.`,
      );
    }
  }
  const id = newId();
  const there = unsaved.filter(({ how }) => how !== "deleted").map(({ path }) => path);
  const files = [...goes.keep, ...there];
  const branch = goes.branch === null ? null : await branchOf(repository.top, goes);
  const [member] = members;
  const settings = await readFile(join(worktree.gitDir, SETTINGS), "utf8").catch((error) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  const item: KeptWorktree = {
    version: 1,
    kind: "worktree",
    id,
    at: Date.now(),
    mainDir: repository.top,
    main: repository.name,
    name,
    dir,
    commit: goes.commit,
    isIn: goes.isIn,
    branch,
    size: goes.size,
    files,
    own: [...goes.ignored, ...goes.own, ...there],
    deleted: unsaved.filter(({ how }) => how === "deleted").map(({ path }) => path),
    ...(settings !== undefined && { settings }),
    ...(member && { registered: { ...(member.setup && { setup: member.setup }) } }),
  };
  let kept: number;
  try {
    kept = await keepFiles(id, dir, files);
    await keep(item);
    const working = await workingIn({ dir });
    if (working) throw new Error(working.why);
  } catch (error) {
    await drop(item).catch(() => {});
    throw new PortmatesError(`${name} was kept: ${(error as Error).message}`);
  }
  try {
    if (unsaved.length > 0) await putAside(dir, unsaved);
    await deleteFolder({ name, dir });
  } catch (error) {
    // While git still has all of it, nothing was deleted.
    if (await exists(join(worktree.gitDir, "HEAD"))) {
      await returnFiles(item, there);
      for (const path of item.deleted) await rm(join(dir, path), { force: true });
      await drop(item);
    }
    throw error;
  }
  await dropMark(dir);
  for (const { name: member } of members) await host.forget(member);
  // One with work of its own stays, and so does the main one.
  const isMain = branch && [goes.isIn, ...MAIN_NAMES].includes(branch.name);
  const gone =
    branch && goes.isIn !== null && !isMain ? await deleteBranches(repository.top, [branch]) : [];
  return { freed: Math.max(0, goes.size - kept), hadBranch: gone.length > 0 };
}

async function branchOf(top: string, { branch, commit }: Pick<Goes, "branch" | "commit">) {
  const ask = await openGit(top, AbortSignal.timeout(10_000));
  const format = "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)";
  const { text } = await ask(["for-each-ref", format, `refs/heads/${branch}`]);
  const line = text.split("\n").find((each) => each.startsWith(`refs/heads/${branch}\0`)) ?? "";
  const [, remote, merge] = line.split("\0");
  return { name: branch as string, commit, ...(remote && merge && { remote, merge }) };
}

/** After they were kept: has the worktree look as it was committed, so that git deletes it. */
async function putAside(dir: string, unsaved: NonNullable<Extra["unsaved"]>): Promise<void> {
  const tracked = unsaved.filter(({ how }) => how !== "new").map(({ path }) => path);
  if (tracked.length > 0) {
    const change = await openChanges(dir);
    for (let at = 0; at < tracked.length; at += 200) {
      const some = tracked.slice(at, at + 200);
      await change(["restore", "--source=HEAD", "--staged", "--worktree", "--", ...some]);
    }
  }
  for (const { path, how } of unsaved)
    if (how === "new") await rm(join(dir, path), { force: true });
}

/** Deletes these branches. Together they are one thing to bring back. */
async function cleanBranches({ top, name }: Repository, branches: Branch[]): Promise<number> {
  if (branches.length === 0) return 0;
  const item: KeptBranches = {
    version: 1,
    kind: "branches",
    id: newId(),
    at: Date.now(),
    mainDir: top,
    main: name,
    branches,
  };
  // First, so that no commit is without a name in between.
  await keep(item);
  const gone = await deleteBranches(top, branches);
  if (gone.length < branches.length) await replace(item, gone);
  return gone.length;
}

/** Leaves only these in it. The new one comes first, so that each keeps its commit. */
async function replace(item: KeptBranches, branches: Branch[]): Promise<void> {
  if (branches.length > 0) await keep({ ...item, id: newId(), branches });
  await drop(item);
}

// What a person decides

export type Decision =
  /** Keeps what isn't committed for some days, and commits that aren't in main on their branch. */
  | { kind: "keep" }
  /** Stops exactly these programs. */
  | { kind: "stop"; programs: LeftProgram[] };

/**
 * Cleans up a worktree that needed a person, who decided. Throws, and leaves it, when it isn't
 * as they were shown it any more.
 */
export const decide = (
  host: Host,
  repository: Repository,
  shown: NeedsYou,
  decision: Decision,
): Promise<Cleaned> =>
  alone(async () => {
    const { name, dir } = shown;
    const changed = (why: string) =>
      new PortmatesError(`${name} was kept, because ${why}. Look at it again.`);
    const { checkouts } = await host.registry.read();
    const find = async () =>
      (await listWorktrees(repository, checkouts)).find((one) => one.dir === dir);
    const worktree = await find();
    if (!worktree) throw changed("it isn’t a worktree any more");
    if (decision.kind === "stop") await stopLeft(name, decision.programs);
    const now = await judge(worktree, { isRunning: host.isRunning, isDone: true, isAsked: true });
    const { verdict } = now;
    // So that what is shown next is how it is.
    if (verdict.kind !== "goes") {
      await changeNeeds(repository, dir, verdict.kind === "needs" ? needsOf(now) : null);
    }
    if (verdict.kind === "stays") throw changed(verdict.why);
    let cleaned: Cleaned;
    if (verdict.kind === "goes") cleaned = await cleanOne(host, repository, worktree, verdict);
    else {
      if (decision.kind === "stop" || verdict.programs.length > 0) {
        throw changed(
          verdict.programs.length > 0
            ? "a program is still running in it"
            : "something in it changed",
        );
      }
      const paths = ({ unsaved }: Pick<NeedsYou, "unsaved">) =>
        unsaved
          .map(({ path, how }) => `${how} ${path}`)
          .sort()
          .join("\n");
      if (paths(verdict) !== paths(shown) || verdict.missing !== shown.missing) {
        throw changed("something in it changed");
      }
      if (verdict.missing > 0 && verdict.branch === null) {
        throw new PortmatesError(
          `${name} was kept, because its commits are on no branch, so they would be lost. Make ` +
            `one in its folder first: git switch -c <name>`,
        );
      }
      cleaned = await cleanOne(
        host,
        repository,
        worktree,
        await asGoing(worktree, verdict),
        verdict,
      );
    }
    await changeNeeds(repository, dir, null);
    return cleaned;
  });

/** Has the last report say this about one worktree, or nothing any more. */
async function changeNeeds({ top }: Repository, dir: string, now: NeedsYou | null): Promise<void> {
  const report = (await readReports()).get(top);
  if (!report) return;
  const needs = report.needs.flatMap((one) => (one.dir === dir ? (now ?? []) : one));
  await writeReport({ ...report, needs });
}

/** What a clean-up needs to know of one that isn't all in main. */
async function asGoing({ dir, mainDir }: Worktree, { commit, branch, missing, main }: Needs) {
  const look = await inspectFolder({ dir, mainDir }, [], { allowsUnsaved: true });
  if (stays(look)) throw new PortmatesError(`It was kept, because ${look.why}.`);
  return { ...look, commit, branch, isIn: missing === 0 ? main : null };
}

const STOP_MS = 5_000;

/** Asks them to quit, once it is sure that each is still the one that was shown. */
async function stopLeft(name: string, programs: LeftProgram[]): Promise<void> {
  const own = process.getuid?.();
  const running = async () => {
    const all = new Map((await listProcesses()).map((one) => [one.pid, one]));
    return programs.filter(({ pid, startedAt }) => {
      const now = all.get(pid);
      return now && !now.zombie && now.startedAt === startedAt && now.user === own;
    });
  };
  signalAll(await running(), "SIGTERM");
  const deadline = Date.now() + STOP_MS;
  for (;;) {
    const left = await running();
    if (left.length === 0) return;
    if (Date.now() >= deadline) {
      throw new PortmatesError(
        `${name} was kept, because ${left.length === 1 ? "a program hasn’t" : `${left.length} programs haven’t`} ` +
          `ended after ${STOP_MS / 1000} seconds. To force that, without a chance to save anything, ` +
          `run: kill -9 ${left.map(({ pid }) => pid).join(" ")}`,
      );
    }
    await delay(100);
  }
}

// Bringing it back

/** Brings back a worktree: the same folder, at the same commit, with the files that were kept. */
export const restoreWorktree = (host: Host, item: KeptWorktree): Promise<string[]> =>
  alone(async () => {
    const { name, dir, mainDir, branch, commit, settings, registered } = item;
    if (await exists(dir)) {
      throw new PortmatesError(
        `${name} can’t come back, because there is something in its place: ${dir}\n` +
          "Move that away, and try again.",
      );
    }
    if (!(await exists(mainDir))) {
      throw new PortmatesError(`${name} can’t come back: its main checkout is gone: ${mainDir}`);
    }
    const said: string[] = [];
    try {
      const isBack = branch !== null && (await isBranchAt(mainDir, branch));
      const change = await openChanges(mainDir, { restores: true });
      await mkdir(dirname(dir), { recursive: true });
      await change(
        branch && isBack
          ? ["worktree", "add", "--quiet", dir, branch.name]
          : ["worktree", "add", "--quiet", "--detach", dir, commit],
      );
      if (branch && !isBack) {
        said.push(
          `Its branch ${branch.name} is somewhere else by now, so none is checked out. It is at ` +
            `the same commit: ${commit.slice(0, 8)}.`,
        );
      }
    } catch (error) {
      if (error instanceof PortmatesError) throw error;
      throw new PortmatesError(`${name} didn’t come back: ${(error as Error).message}`);
    }
    try {
      const git = settings === undefined ? null : await findGit(dir);
      if (git) await writeFile(join(git.gitDir, SETTINGS), settings as string);
      await returnFiles(item);
      for (const path of item.deleted) await rm(join(dir, path), { force: true });
    } catch (error) {
      throw new PortmatesError(
        `${name} is back, but not all of its files are: ${(error as Error).message}\n` +
          `They are still in ${filesDir(item)}.`,
      );
    }
    if (registered) {
      const checkout = await host.registry.ensure(dir);
      if (registered.setup) await host.registry.setSetup(checkout.name, registered.setup);
    }
    await drop(item);
    return said;
  });

/** Makes the branch again if it is gone. False when one with that name is elsewhere, or in use. */
async function isBranchAt(top: string, branch: Branch): Promise<boolean> {
  if (await returnBranch(top, branch)) return true;
  const ask = await openGit(top, AbortSignal.timeout(10_000));
  const format = "--format=%(refname)%00%(objectname)%00%(worktreepath)";
  const { text } = await ask(["for-each-ref", format, `refs/heads/${branch.name}`]);
  return text.split("\n").includes(`refs/heads/${branch.name}\0${branch.commit}\0`);
}

/** Brings back these branches, or all. Returns the names that others have by now. */
export const restoreBranches = (item: KeptBranches, only?: string): Promise<string[]> =>
  alone(async () => {
    const taken: string[] = [];
    const left: Branch[] = [];
    for (const branch of item.branches) {
      if (only !== undefined && branch.name !== only) left.push(branch);
      else if (!(await returnBranch(item.mainDir, branch))) {
        taken.push(branch.name);
        left.push(branch);
      }
    }
    await replace(item, left);
    return taken;
  });

/** Deletes what was kept before its time is over. */
export const dropKept = (item: KeptItem): Promise<void> => alone(() => drop(item));

/** Deletes what was kept long enough. */
export const tidy = (): Promise<void> => alone(() => dropExpired());

/** Shows a folder in the Finder. */
export function showFolder(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/open", [dir], (error) => (error ? reject(error) : resolve()));
  });
}
