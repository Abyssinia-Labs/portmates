/** Every worktree of a repository, and whether it can go, needs a person, or stays. It only reads. */
import { realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { findGit, findProject, isMissing, toLabel } from "../config.ts";
import { lookAtWork, openGit, type Unsaved } from "../finished.ts";
import { listProcesses, type ProcessInfo } from "../processes.ts";
import { lastUsed } from "../status.ts";
import type { Checkout } from "../types.ts";
import { allProgramsIn, type FoundProgram } from "../working-folders.ts";
import { type Inspected, inspectFolder, isWithin, stays } from "../worktree-folder.ts";
import type { Mark } from "./records.ts";

const DAY_MS = 24 * 3600_000;
/** How long nobody used it before it goes. */
const REST_MS = 2 * DAY_MS;
/** How long before a person is asked about what isn't committed, or isn't in main. */
const UNSAVED_MS = 7 * DAY_MS;
const COMMITS_MS = 14 * DAY_MS;
/** For everything git is asked about one worktree. */
const GIT_MS = 20_000;

/** A repository whose main checkout is a project. */
export interface Repository {
  /** Its main checkout's top folder. */
  top: string;
  /** What Portmates calls it. */
  name: string;
}

export interface Worktree {
  dir: string;
  /** What Portmates calls it, or would. */
  name: string;
  /** Where its own HEAD is. */
  gitDir: string;
  mainDir: string;
  isLocked: boolean;
  /** The projects in it that Portmates knows. */
  members: Checkout[];
}

/** A program that works in a worktree, although what started it has ended. */
export interface LeftProgram {
  pid: number;
  /** In whole seconds, as ms. Tells it apart from a later one with the same pid. */
  startedAt: number;
  name: string;
}

/** It can go. */
export interface Goes extends Inspected {
  kind: "goes";
  commit: string;
  branch: string | null;
  /** The branch that has its work, "main". */
  isIn: string;
}

/** Only a person can say what becomes of it. */
export interface Needs {
  kind: "needs";
  /** Not committed. When there is something, that comes first. */
  unsaved: Unsaved[];
  /** How many commits aren't in main. */
  missing: number;
  /** Everything else is done, and these still run in it. */
  programs: LeftProgram[];
  commit: string;
  branch: string | null;
  /** The main branch's name. */
  main: string;
}

/** It stays as it is, and nobody has to do anything. */
export interface StaysThere {
  kind: "stays";
  /** Goes behind the worktree's name: "a program works in it: zsh". */
  why: string;
}

export type Verdict = Goes | Needs | StaysThere;

export interface Judged {
  worktree: Worktree;
  /** When it was used last, as far as that shows. */
  usedAt: number;
  verdict: Verdict;
}

/** The repository of this folder's project, by its main checkout. Null outside git. */
export async function repositoryOf(dir: string, checkouts: Checkout[]): Promise<Repository | null> {
  const git = await findGit(await realpath(dir));
  if (!git) return null;
  const top = git.mainDir ?? git.top;
  const mains = checkouts.filter((one) => one.mainDir === undefined && isWithin(one.dir, top));
  const main = mains.find((one) => one.dir === top) ?? mains.find((one) => one.cleanUp) ?? mains[0];
  return { top, name: main?.name ?? (toLabel(git.repository) || "project") };
}

/** Whether somebody turned clean-up on for this repository. */
export const isOnFor = (top: string, checkouts: Checkout[]): boolean =>
  checkouts.some((one) => one.cleanUp && one.mainDir === undefined && isWithin(one.dir, top));

/** All linked worktrees whose folder is there. */
export async function listWorktrees(
  { top, name: main }: Repository,
  checkouts: Checkout[],
): Promise<Worktree[]> {
  const ask = await openGit(top, AbortSignal.timeout(GIT_MS));
  const { text } = await ask(["worktree", "list", "--porcelain", "-z"]);
  const found: Worktree[] = [];
  // Each ends with an empty line, and the first is the main checkout.
  for (const entry of text.split("\0\0").slice(1)) {
    const lines = entry.split("\0");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined) continue;
    let dir: string;
    try {
      dir = await realpath(path);
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    const git = await findGit(dir);
    if (git?.top !== dir || git.mainDir !== top) continue;
    const members = checkouts.filter((one) => one.mainDir === top && isWithin(one.dir, dir));
    const known = members.find((one) => one.dir === dir)?.name;
    const usual = `${main}-${toLabel(basename(dir))}`;
    found.push({
      dir,
      name:
        known ??
        (await findProject(dir).then(
          (project) => (project.dir === dir ? project.name : usual),
          () => usual,
        )),
      gitDir: git.gitDir,
      mainDir: top,
      isLocked: lines.some((line) => /^locked( |$)/.test(line)),
      members,
    });
  }
  return found;
}

export interface JudgeOptions {
  isRunning(checkout: Checkout): boolean;
  mark?: Mark | null;
  now?: number;
  /** A person or an agent said that it is done, so it doesn't have to rest. */
  isDone?: boolean;
  /** Asks about it at once, and not only after some quiet days. */
  isAsked?: boolean;
  /** Who works in it, when that is known already. */
  programs?: FoundProgram[];
  /** These processes ask, and will be gone. So then only what was left running counts. */
  isLeaving?: Set<number>;
}

/** Looks at one worktree. Never throws: what can't be told keeps it. */
export async function judge(worktree: Worktree, options: JudgeOptions): Promise<Judged> {
  let usedAt = 0;
  const stay = (why: string): Judged => ({ worktree, usedAt, verdict: { kind: "stays", why } });
  try {
    const { dir, gitDir, mainDir, members } = worktree;
    const { isRunning, mark, now = Date.now(), isAsked = false } = options;
    usedAt = Math.max(
      ...members.map((one) => Math.max(lastUsed(one), one.registeredAt ?? 0)),
      ...(await Promise.all(["HEAD", "index", "logs/HEAD"].map((name) => changedAt(gitDir, name)))),
    );
    if (members.some((one) => isRunning(one))) return stay("it is running");
    if (members.some((one) => one.autostart)) return stay("it starts when you log in");
    if (worktree.isLocked) return stay("git has it locked");

    const work = await lookAtWork(dir, AbortSignal.timeout(GIT_MS));
    if (typeof work === "string") return stay(work);
    const { head, branch, unsaved, main, missing } = work;
    if (main === null) return stay("its repository has no main branch");
    const asked = await Promise.all(unsaved.map(({ path }) => changedAt(dir, path)));
    usedAt = Math.max(usedAt, ...asked);
    const quiet = now - usedAt;
    const about = { unsaved, missing, commit: head, branch, main: main.name };
    const programsLeft = async (): Promise<LeftProgram[]> => {
      // Whoever says that it is done hears everything at once.
      if (!options.isLeaving) return [];
      const found = options.programs ?? (await allProgramsIn([dir]))[0] ?? [];
      return (await whoIsLeft(found, options.isLeaving)).left;
    };
    if (unsaved.length > 0) {
      if (isAsked || quiet >= UNSAVED_MS) {
        const programs = await programsLeft();
        return { worktree, usedAt, verdict: { kind: "needs", ...about, programs } };
      }
      return stay("something in it isn’t committed");
    }
    if (missing > 0) {
      if (isAsked || quiet >= COMMITS_MS) {
        const programs = await programsLeft();
        return { worktree, usedAt, verdict: { kind: "needs", ...about, programs } };
      }
      return stay(
        `${counted(missing, "commit")} in it ${missing === 1 ? "isn’t" : "aren’t"} in ${main.name}`,
      );
    }
    const isDone = options.isDone === true || mark?.done?.commit === head;
    if (!isDone && quiet < REST_MS) return stay("it was used in the last 2 days");

    const found = options.programs ?? (await allProgramsIn([dir]))[0] ?? [];
    if (found.length > 0) {
      const { left, others } = await whoIsLeft(found, options.isLeaving);
      const [first] = others;
      if (first && !options.isLeaving) {
        return stay(
          `${first.isSure ? "a program works" : "a program may be working"} in it: ${first.name}`,
        );
      }
      if (left.length > 0) {
        return { worktree, usedAt, verdict: { kind: "needs", ...about, programs: left } };
      }
    }
    const look = await inspectFolder({ dir, mainDir }, []);
    if (stays(look)) return stay(look.why);
    const verdict: Goes = { kind: "goes", ...look, commit: head, branch, isIn: main.name };
    return { worktree, usedAt, verdict };
  } catch {
    return stay("not all of it can be looked at");
  }
}

/** Looks at all of them. Who works where is asked once. */
export async function judgeAll(
  worktrees: Worktree[],
  options: Omit<JudgeOptions, "programs" | "mark"> & {
    marks: Map<string, Mark>;
    /** Stops between two of them, and has this reject. */
    signal?: AbortSignal;
  },
): Promise<Judged[]> {
  const { marks, signal, ...others } = options;
  if (worktrees.length === 0) return [];
  const programs = await allProgramsIn(worktrees.map(({ dir }) => dir)).catch(() => null);
  const judged: Judged[] = [];
  for (const [i, worktree] of worktrees.entries()) {
    signal?.throwIfAborted();
    if (programs === null) {
      const why = "it can’t be told whether a program works in it";
      judged.push({ worktree, usedAt: 0, verdict: { kind: "stays", why } });
      continue;
    }
    const mark = marks.get(worktree.dir) ?? null;
    judged.push(await judge(worktree, { ...others, mark, programs: programs[i] ?? [] }));
  }
  return judged;
}

/**
 * Tells what was left running from what somebody still uses: at the top of the first is a
 * program whose parent has ended, so that macOS' first process took it over.
 */
export async function whoIsLeft(
  found: FoundProgram[],
  except: Set<number> = new Set(),
  processes?: ProcessInfo[],
): Promise<{ left: LeftProgram[]; others: FoundProgram[] }> {
  const all = new Map((processes ?? (await listProcesses())).map((one) => [one.pid, one]));
  const here = new Set(found.map(({ pid }) => pid));
  const topOf = (pid: number): number => {
    let top = pid;
    for (
      let up = all.get(pid)?.parent;
      up !== undefined && here.has(up);
      up = all.get(up)?.parent
    ) {
      top = up;
    }
    return top;
  };
  const left: LeftProgram[] = [];
  const others: FoundProgram[] = [];
  const excepted = new Set([...except].map(topOf));
  for (const program of found) {
    const info = all.get(program.pid);
    // It ended meanwhile.
    if (program.isSure && (!info || info.zombie)) continue;
    const top = topOf(program.pid);
    if (excepted.has(top)) continue;
    const isLeft =
      program.isSure && all.get(top)?.parent === 1 && info?.user === process.getuid?.();
    if (isLeft && info)
      left.push({ pid: program.pid, startedAt: info.startedAt, name: program.name });
    else others.push(program);
  }
  return { left, others };
}

const changedAt = (dir: string, name: string): Promise<number> =>
  stat(join(dir, name)).then(
    ({ mtimeMs }) => mtimeMs,
    (error) => {
      if (isMissing(error)) return 0;
      throw error;
    },
  );

export const counted = (count: number, what: string): string =>
  `${count} ${what}${count === 1 ? "" : "s"}`;
