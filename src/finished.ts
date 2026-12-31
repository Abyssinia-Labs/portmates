/**
 * Whether the work in a stopped worktree is done, so that its record can go. It asks git,
 * which is slow next to reading a few files, so the status never waits for it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { exists, findGit, type Git, readBranch } from "./config.ts";
import { lastUsed } from "./status.ts";
import type { Checkout, ProjectStatus } from "./types.ts";

export interface Finished {
  /**
   * The branch that has all of its work, "main". Null: its commits were pushed, are still on
   * another branch of the remote, and its own branch there was deleted.
   */
  main: string | null;
}

/** False: it isn't finished. Null: that can't be told, or it isn't about a worktree. */
export type Verdict = Finished | false | null;

/** A worktree that was just made has all its work in main as well, so it has to rest first. */
const REST_MS = 2 * 24 * 3600_000;
/** For everything git is asked about one worktree. */
const TIME_LIMIT_MS = 10_000;
/** How many worktrees are looked at side by side. */
const AT_ONCE = 3;
/** How long an answer counts in the dashboard while nothing about the worktree changed. */
const ANSWER_MS = 10 * 60_000;
/** How many commits of the main branch are compared with a branch that was squashed. */
const COMPARED = 100;

/** Whether a stopped worktree wasn't used for long enough. Null: nothing says since when. */
export function hasRested(checkout: Checkout, now = Date.now()): boolean | null {
  const since = lastUsed(checkout) || checkout.registeredAt;
  return since === undefined ? null : now - since >= REST_MS;
}

/** Whether the worktree of a project that isn't running is finished. Never throws. */
export async function isFinished(
  checkout: Checkout,
  { signal, limit = TIME_LIMIT_MS }: { signal?: AbortSignal; limit?: number } = {},
): Promise<Verdict> {
  if (checkout.mainDir === undefined) return null;
  // Somebody chose to have it at every login, so it is still wanted.
  if (checkout.autostart) return false;
  const rested = hasRested(checkout);
  if (!rested) return rested;
  const timeout = AbortSignal.timeout(limit);
  try {
    return await askGit(checkout.dir, signal ? AbortSignal.any([signal, timeout]) : timeout);
  } catch {
    // Git is missing, failed or took too long. Whatever it is, it can't tell.
    return null;
  }
}

/** Looks at several, a few at a time. In the same order. */
export async function areFinished(checkouts: Checkout[], signal?: AbortSignal): Promise<Verdict[]> {
  const verdicts: Verdict[] = checkouts.map(() => null);
  const waiting = [...checkouts.entries()];
  const lookOn = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [index, checkout] = next;
      verdicts[index] = await isFinished(checkout, signal && { signal });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lookOn));
  return verdicts;
}

export interface FinishedWatch {
  /**
   * The finished ones among these, by name, as far as that is known by now. Starts to look at
   * those that are new, changed or weren't looked at for a while, and doesn't wait for it.
   */
  of(projects: ProjectStatus[]): Map<string, Finished>;
  /** Drops what is known about this one, so that the next read asks again. */
  drop(name: string): void;
  /** Ends what is still being asked. */
  close(): void;
}

/** For the dashboard, which reads every few seconds. */
export function watchFinished(look = areFinished): FinishedWatch {
  const closing = new AbortController();
  let known = new Map<string, { version: string; until: number; verdict: Verdict }>();
  let isLooking = false;

  const lookAt = async (projects: ProjectStatus[]) => {
    isLooking = true;
    try {
      const verdicts = await look(
        projects.map(({ checkout }) => checkout),
        closing.signal,
      );
      // All of them at once, so that the screen changes once.
      const until = performance.now() + ANSWER_MS;
      for (const [i, project] of projects.entries()) {
        const verdict = verdicts[i] ?? null;
        known.set(project.checkout.name, { version: versionOf(project), until, verdict });
      }
    } finally {
      isLooking = false;
    }
  };

  return {
    drop: (name) => known.delete(name),
    close: () => closing.abort(),
    of(projects) {
      const can = projects.filter(
        ({ checkout, state, gone }) =>
          (state === "stopped" || state === "failed") &&
          !gone &&
          checkout.mainDir !== undefined &&
          !checkout.autostart &&
          hasRested(checkout) === true,
      );
      const names = new Set(can.map(({ checkout }) => checkout.name));
      known = new Map([...known].filter(([name]) => names.has(name)));
      const now = performance.now();
      const isSame = (project: ProjectStatus) =>
        known.get(project.checkout.name)?.version === versionOf(project);
      const asked = can.filter(
        (project) => !isSame(project) || (known.get(project.checkout.name)?.until ?? 0) < now,
      );
      if (asked.length > 0 && !isLooking && !closing.signal.aborted) lookAt(asked).catch(() => {});
      return new Map(
        can.filter(isSame).flatMap(({ checkout: { name } }): [string, Finished][] => {
          const verdict = known.get(name)?.verdict;
          return verdict ? [[name, verdict]] : [];
        }),
      );
    },
  };
}

/** What the status knows without asking git, and that changes when somebody works there. */
const versionOf = ({ checkout, branch = "" }: ProjectStatus): string =>
  [checkout.dir, checkout.mainDir, lastUsed(checkout), branch].join("\n");

// Asking git

/** In a worktree's own git folder while something is under way there. */
const UNDER_WAY = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
  "sequencer",
];

export const MAIN_NAMES = ["main", "master"];

/** Asks git with these arguments. Throws unless it ends with one of the codes in `ok`. */
export type Ask = (args: string[], options?: { input?: string; ok?: number[] }) => Promise<Answer>;

interface Answer {
  code: number;
  text: string;
  /** One character for each byte, for comparing what isn't text. */
  bytes: string;
}

/** A linked worktree that git can say something about, or why it can't. */
type Opened = { git: Git; ask: Ask; head: string } | "unknown" | "under way";

async function openWorktree(dir: string, signal: AbortSignal): Promise<Opened> {
  const git = await findGit(dir);
  if (git?.mainDir === undefined) return "unknown";
  const ask = await openGit(git.top, signal);

  // A worktree whose .git file is gone would be taken for a folder of the repository around it.
  const [top, head] = lines((await ask(["rev-parse", "--show-toplevel", "HEAD^{commit}"])).text);
  if (top !== git.top || head === undefined) return "unknown";
  const underWay = await Promise.all(UNDER_WAY.map((name) => exists(join(git.gitDir, name))));
  if (underWay.includes(true)) return "under way";
  return (await hasSubmodules(ask, git.top)) ? "unknown" : { git, ask, head };
}

async function askGit(dir: string, signal: AbortSignal): Promise<Verdict> {
  const opened = await openWorktree(dir, signal);
  if (opened === "unknown") return null;
  if (opened === "under way") return false;
  const { git, ask, head } = opened;
  // The settings that a repository can have for this don't count.
  const changes = ["--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"];
  if ((await ask(["status", ...changes])).text !== "") return false;

  const main = await findMainBranch(ask);
  const inMain = main ? await isAncestor(ask, head, main.ref) : false;
  if (main && inMain) return { main: main.name };

  if (main && (await isSquashedInto(ask, head, main.ref))) return { main: main.name };
  const branch = await readBranch(git);
  if (branch === null || !(await isRemoteGone(ask, branch))) return false;
  // Git keeps nothing about the last push once the remote branch is gone. So whether all commits
  // were pushed shows only in where they are now.
  const missing = await ask(["rev-list", "--max-count=1", head, "--not", "--remotes"]);
  return missing.text === "" ? { main: null } : false;
}

/** A file that isn't committed as it is. */
export interface Unsaved {
  path: string;
  how: "new" | "changed" | "deleted";
}

/** What git knows about the work in a worktree. */
export interface Work {
  head: string;
  /** Null: no branch is checked out. */
  branch: string | null;
  unsaved: Unsaved[];
  main: MainBranch | null;
  /** How many commits aren't in the main branch. 0 also when one there makes the same change. */
  missing: number;
}

/**
 * The same questions as for a finished one, with all of the answers. A text says why git can't
 * tell. Throws when git fails or takes too long.
 */
export async function lookAtWork(dir: string, signal: AbortSignal): Promise<Work | string> {
  const opened = await openWorktree(dir, signal);
  if (opened === "unknown") return "git can’t tell what is in it";
  if (opened === "under way") return "a merge or a rebase is under way in it";
  const { git, ask, head } = opened;
  const options = ["--porcelain", "-z", "--untracked-files=all", "--no-renames"];
  const { text } = await ask(["status", ...options, "--ignore-submodules=dirty"]);
  const entries = text.split("\0").slice(0, -1);
  const unsaved = await Promise.all(
    entries.map(async (entry): Promise<Unsaved> => {
      const path = entry.slice(3);
      if (entry.startsWith("??")) return { path, how: "new" };
      const isThere = await lstat(join(git.top, path)).then(
        () => true,
        () => false,
      );
      return { path, how: isThere ? "changed" : "deleted" };
    }),
  );
  const main = await findMainBranch(ask);
  let missing = Number.NaN;
  if (main) {
    missing = Number((await ask(["rev-list", "--count", head, `^${main.ref}`])).text);
    if (missing > 0 && (await isSquashedInto(ask, head, main.ref))) missing = 0;
  }
  return { head, branch: await readBranch(git), unsaved, main, missing };
}

export interface MainBranch {
  ref: string;
  /** "main" */
  name: string;
}

/** The main branch as it was last fetched, or else the local one. */
export async function findMainBranch(ask: Ask): Promise<MainBranch | null> {
  const remote = "refs/remotes/origin/";
  const refs = [
    `${remote}HEAD`,
    ...MAIN_NAMES.map((name) => remote + name),
    ...MAIN_NAMES.map((name) => `refs/heads/${name}`),
  ];
  // It leaves out a HEAD that leads to a branch that is gone.
  const { text } = await ask(["for-each-ref", "--format=%(refname) %(symref)", ...refs]);
  const found = new Map(lines(text).map((each) => each.split(" ") as [string, string]));
  const ref = refs.find((each) => found.has(each));
  if (ref === undefined) return null;
  const real = found.get(ref) || ref;
  return { ref, name: real.replace(/^refs\/(heads|remotes\/[^/]+)\//, "") };
}

const isAncestor = async (ask: Ask, commit: string, of: string): Promise<boolean> =>
  (await ask(["merge-base", "--is-ancestor", commit, of], { ok: [0, 1] })).code === 0;

/** Whether the branch follows one at the remote that isn't there any more. */
async function isRemoteGone(ask: Ask, branch: string): Promise<boolean> {
  const ref = `refs/heads/${branch}`;
  const { text } = await ask(["for-each-ref", "--format=%(refname) %(upstream:track)", ref]);
  return lines(text).includes(`${ref} [gone]`);
}

/**
 * Whether one commit in the main branch makes exactly the change that this one makes since it
 * left there, as after a squash merge. A commit that wasn't pushed makes that another change.
 */
export async function isSquashedInto(ask: Ask, head: string, main: string): Promise<boolean> {
  const [base] = lines((await ask(["merge-base", main, head], { ok: [0, 1] })).text);
  if (base === undefined) return false;
  const names = await ask([...DIFF, "--name-only", "-z", base, head]);
  const files = names.text.split("\0").slice(0, -1);
  const [first] = files;
  // Nothing is left of what its commits did.
  if (first === undefined) return true;

  const range = [`--max-count=${COMPARED}`, "--no-merges", `${base}..${main}`];
  const revisions = await ask(["rev-list", ...range, "--", first]);
  if (revisions.text === "") return false;
  const listed = await ask([...DIFF, "--stdin", "--name-only", "-z"], { input: revisions.text });
  const commits = new Set(lines(revisions.text));
  const filesOf = new Map<string, string[]>();
  let current: string[] = [];
  for (const each of listed.text.split("\0").slice(0, -1)) {
    if (commits.has(each)) {
      current = [];
      filesOf.set(each, current);
    } else current.push(each);
  }
  const alike = [...filesOf].filter(([, its]) => its.join("\0") === files.join("\0"));
  if (alike.length === 0) return false;
  const change = await changeOf(ask, base, head);
  for (const [commit] of alike) {
    if ((await changeOf(ask, `${commit}^`, commit)) === change) return true;
  }
  return false;
}

/** Runs no program that the repository names for showing differences. */
const DIFF = ["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv"];

/** Tells a change apart from others, wherever in the files it is made. */
async function changeOf(ask: Ask, from: string, to: string): Promise<string> {
  const { bytes } = await ask([...DIFF, "-p", "--binary", "--full-index", from, to]);
  // Lines of the files themselves begin with a space, a plus or a minus.
  const change = bytes.replace(/^@@ .*$/gm, "@@").replace(/^index .*\n/gm, "");
  return createHash("sha256").update(change, "latin1").digest("hex");
}

/**
 * Whether there are other repositories in it. Git would look into those with their own
 * settings, which could name programs to run, so what is in them isn't known.
 */
async function hasSubmodules(ask: Ask, top: string): Promise<boolean> {
  const { text } = await ask(["ls-files", "--stage", "-z"]);
  const paths = text.split("\0").filter((entry) => entry.startsWith("160000 "));
  const there = paths.map((entry) =>
    exists(join(top, entry.slice(entry.indexOf("\t") + 1), ".git")),
  );
  return (await Promise.all(there)).includes(true);
}

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

/**
 * Git for one worktree: it reads, and does nothing else. The folder may hold anything, so no
 * setting in it may name a program that then runs, and nothing may lead to the network.
 */
export async function openGit(top: string, signal: AbortSignal): Promise<Ask> {
  const { program, begin } = await prepareGit(top, signal);
  return (args, options) => execute(program, [...begin, ...args], signal, options);
}

export interface PreparedGit {
  program: string;
  /** What comes before the command: the folder, and what is turned off. */
  begin: string[];
}

/**
 * Git for the folder `top`. What the settings in `others` could run is turned off, too. Only
 * with its filters does git write files as they were, such as those of Git LFS.
 */
export async function prepareGit(
  top: string,
  signal: AbortSignal,
  others: string[] = [],
  { keepsFilters = false } = {},
): Promise<PreparedGit> {
  const program = await findProgram(signal);
  const settings = [
    // Empty also turns it off for versions that take it for the name of a program.
    "core.fsmonitor=",
    "core.hooksPath=/dev/null",
  ];
  const begin = (dir: string) => [
    ...settings.flatMap((setting) => ["-c", setting]),
    ...["-C", dir, "--no-pager", "--no-optional-locks", "--literal-pathspecs"],
  ];

  // Status has these programs read the files that seem to have changed.
  const filter = /^filter\.(.*)\.[^.]+$/s;
  const list = ["config", "--list", "--name-only", "-z", "--includes"];
  const names = new Set<string>();
  for (const dir of [top, ...others]) {
    if (keepsFilters) break;
    const { text } = await execute(program, [...begin(dir), ...list], signal);
    for (const each of text.split("\0")) {
      const name = filter.exec(each)?.[1];
      if (name !== undefined) names.add(name);
    }
  }
  for (const name of names) {
    if (name.includes("=")) throw new Error("This filter can't be turned off.");
    settings.push(`filter.${name}.clean=`, `filter.${name}.smudge=`, `filter.${name}.process=`);
    settings.push(`filter.${name}.required=false`);
  }
  return { program, begin: begin(top) };
}

const APPLE_GIT = "/usr/bin/git";

/** The first one on the PATH. */
async function findProgram(signal: AbortSignal): Promise<string> {
  for (const folder of (process.env.PATH ?? "").split(":")) {
    const program = join(folder, "git");
    if (!isAbsolute(folder) || !(await exists(program).catch(() => false))) continue;
    // Without Apple's developer tools, theirs opens a window that offers to install them.
    if (program === APPLE_GIT) await execute("/usr/bin/xcode-select", ["-p"], signal);
    return program;
  }
  throw new Error("There is no git.");
}

/** What git needs of the environment. The rest could lead it to another repository. */
const KEPT = ["PATH", "HOME", "USER", "TMPDIR", "XDG_CONFIG_HOME", "DEVELOPER_DIR"];

/** The environment for git, which leads it nowhere else and lets it ask nothing. */
export function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    LC_ALL: "C",
    // The commits that a partial clone left out would be fetched when they are needed.
    GIT_NO_LAZY_FETCH: "1",
    // No way of reaching another repository is allowed.
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const name of KEPT) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

function execute(
  program: string,
  args: string[],
  signal: AbortSignal,
  { input = "", ok = [0] }: { input?: string; ok?: number[] } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      {
        cwd: "/",
        env: gitEnvironment(),
        signal,
        killSignal: "SIGKILL",
        encoding: "buffer",
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout) => {
        const code = error ? error.code : 0;
        if (typeof code !== "number" || !ok.includes(code)) return reject(error);
        resolve({ code, text: stdout.toString("utf8"), bytes: stdout.toString("latin1") });
      },
    );
    // It may have ended without reading this.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
