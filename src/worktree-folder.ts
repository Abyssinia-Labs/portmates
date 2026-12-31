/**
 * Whether the folder of a finished worktree can be deleted without losing what is only there,
 * and deleting it. Git deletes what it ignores without a word, so that is looked at here.
 * A wrong yes loses somebody's work: whatever can't be told keeps its folder.
 */
import { spawn } from "node:child_process";
import type { Stats } from "node:fs";
import { access, constants, lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { exists, findGit, type Git, isMissing } from "./config.ts";
import { type Ask, gitEnvironment, openGit, prepareGit } from "./finished.ts";
import { type Checkout, PortmatesError } from "./types.ts";
import { programsIn } from "./working-folders.ts";

/** Its folder can go. */
export interface Deletable {
  /** What deleting it frees, in bytes, without its packages. */
  size: number;
  /**
   * The folders in it that git ignores and that are neither packages nor a cache, such as
   * "packages/web/.convex". Whoever is asked has to know about these.
   */
  ignored: string[];
}

/** Its folder stays. */
export interface Stays {
  /** Goes behind the worktree's name: "its .env.local isn’t in the main checkout". */
  why: string;
  /** A file of its own, a program that works there, or anything else. */
  about: "file" | "program" | "other";
}

export type Look = Deletable | Stays;

export const stays = (look: Look): look is Stays => "why" in look;

/** For everything about one folder. Walking through a large one takes a few seconds. */
const TIME_LIMIT_MS = 60_000;

/** Folders that an install fills. */
export const PACKAGES = new Set(["node_modules", ".pnpm-store"]);
/** Folders that a tool makes again when they are missing, with nothing else in them. */
const CACHES = new Set([
  ".angular",
  ".next",
  ".nuxt",
  ".parcel-cache",
  ".svelte-kit",
  ".turbo",
  ".vite",
  "__pycache__",
]);
/** The same for files, with the ones that an install writes. */
const isMadeAgain = (path: string): boolean =>
  /(^|\/)(\.DS_Store|\.eslintcache|\.stylelintcache|next-env\.d\.ts|\.pnp\.c?js|\.pnp\.loader\.mjs)$/.test(
    path,
  ) || /\.tsbuildinfo$|(^|\/)\.yarn\/(install-state\.gz|build-state\.yml)$/.test(path);
/** Yarn keeps its packages in these. */
const isYarns = (path: string): boolean => /(^|\/)\.yarn\/(cache|unplugged)$/.test(path);

/** Settings and secrets, which people write by hand. */
const isSettings = (name: string): boolean => /^\.(env|dev\.vars)/i.test(name);

/** What only a repository has, of git or of another kind, or a worktree of one. */
const REPOSITORIES = [".git", ".jj", ".hg", ".sl"];
/** A repository without a working copy has these at its top. */
const BARE = ["HEAD", "objects", "refs"];

/** Thrown when something is found that keeps the folder, however much there is left to look at. */
class Keeps extends Error {
  readonly reason: Stays;
  constructor(why: string, about: Stays["about"] = "other") {
    super(why);
    this.reason = { why, about };
  }
}

export interface LookOptions {
  signal?: AbortSignal;
  limit?: number;
}

/**
 * Looks at the folder of a worktree, but not at who works there: see `workingIn`. `known` is
 * every checkout in the registry. It only reads, and never throws.
 */
export async function lookAtFolder(
  checkout: Checkout,
  known: Checkout[],
  { signal, limit = TIME_LIMIT_MS }: LookOptions = {},
): Promise<Look> {
  const timeout = AbortSignal.timeout(limit);
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await look(checkout, known, both);
  } catch (error) {
    if (error instanceof Keeps) return error.reason;
    const why = both.aborted ? "looking at it took too long" : "not all of it can be looked at";
    return { why, about: "other" };
  }
}

/** Who works in the folder, as a reason to keep it. Null: nobody. Never throws. */
export async function workingIn({ dir }: Pick<Checkout, "dir">): Promise<Stays | null> {
  const [found = null] = await workingInEach([dir]);
  return found;
}

async function workingInEach(dirs: string[]): Promise<(Stays | null)[]> {
  try {
    return (await programsIn(dirs)).map((found) => {
      if (!found) return null;
      const why = found.isSure ? "a program works in it" : "a program may be working in it";
      return { why: `${why}: ${found.name}`, about: "program" };
    });
  } catch {
    return dirs.map(() => ({
      why: "it can’t be told whether a program works in it",
      about: "program",
    }));
  }
}

/** Looks at several, one after the other, and at who works there. In the same order. */
export async function lookAtFolders(
  checkouts: Checkout[],
  known: Checkout[],
  options: LookOptions = {},
): Promise<Look[]> {
  const working = await workingInEach(checkouts.map(({ dir }) => dir));
  const looks: Look[] = [];
  for (const [i, checkout] of checkouts.entries()) {
    looks.push(working[i] ?? (await lookAtFolder(checkout, known, options)));
  }
  return looks;
}

/** The same, for whoever keeps the files that are only there somewhere else. */
export interface Inspected extends Deletable {
  /** Every file and folder that git ignores and no tool makes again, without what is in another. */
  keep: string[];
  /** Those files among them that the main checkout doesn't have. */
  own: string[];
}

/** Like `lookAtFolder`, but files of its own don't keep the folder. */
export async function inspectFolder(
  checkout: Place,
  known: Checkout[],
  {
    signal,
    limit = TIME_LIMIT_MS,
    allowsUnsaved = false,
  }: LookOptions & { allowsUnsaved?: boolean } = {},
): Promise<Inspected | Stays> {
  const timeout = AbortSignal.timeout(limit);
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await inspect(checkout, known, both, allowsUnsaved);
  } catch (error) {
    if (error instanceof Keeps) return error.reason;
    const why = both.aborted ? "looking at it took too long" : "not all of it can be looked at";
    return { why, about: "other" };
  }
}

type Place = Pick<Checkout, "dir" | "mainDir">;

async function look(checkout: Checkout, known: Checkout[], signal: AbortSignal): Promise<Look> {
  const { size, ignored, own } = await inspect(checkout, known, signal);
  const settings = ignored.find((path) => isSettings(basename(path)));
  if (settings !== undefined) throw new Keeps(`${shown(settings)} in it may only be there`, "file");
  if (own.length > 0) throw await ownFiles(own, checkout.mainDir as string);
  return { size, ignored };
}

async function inspect(
  checkout: Place,
  known: Checkout[],
  signal: AbortSignal,
  allowsUnsaved = false,
): Promise<Inspected> {
  const { dir } = checkout;
  const git = await findWorktree(checkout, known);
  // The slow part goes first, so that the rest is still true when the folder is deleted.
  const found = await walk(dir, signal);
  const ask = await openGit(dir, signal);
  if (await exists(join(git.gitDir, "locked"))) throw new Keeps("git has it locked");
  await lookAtTracked(ask, git);
  const { folders, files } = await findIgnored(ask, dir, found, allowsUnsaved);
  const own: string[] = [];
  const mainDir = git.mainDir as string;
  for (const file of files) {
    signal.throwIfAborted();
    if (!(await isInMain(file, dir, mainDir, signal))) own.push(file);
  }
  const alone = files.filter((file) => !folders.some((folder) => isWithin(file, folder)));
  return { size: found.size, ignored: folders, own, keep: [...folders, ...alone] };
}

/** Makes sure that the folder is a whole linked worktree, and no other project's. */
async function findWorktree({ dir, mainDir }: Place, known: Checkout[]): Promise<Git> {
  const git = await findGit(dir);
  const isLinked =
    git?.mainDir !== undefined &&
    git.mainDir === mainDir &&
    (await lstat(join(git.top, ".git"))).isFile();
  if (!git || !isLinked) throw new Keeps("git doesn’t know it as a worktree of its project");
  if (git.top !== dir) throw new Keeps("it is only a part of its worktree");
  if ((await realpath(dir)) !== dir) throw new Keeps("it was moved, and only a link is there");
  if (isWithin(mainDir as string, dir)) throw new Keeps("its main checkout is in it");
  const inside = known.find((other) => other.dir !== dir && isWithin(other.dir, dir));
  if (inside) throw new Keeps(`${inside.name} is in it, too`);
  // Git would empty it, and only then find out that it can't remove it.
  if (!(await isWritable(dirname(dir)))) throw new Keeps("the folder around it can’t be changed");
  return git;
}

export const isWithin = (path: string, dir: string): boolean =>
  path === dir || path.startsWith(`${dir}/`);

const isWritable = (dir: string): Promise<boolean> =>
  access(dir, constants.R_OK | constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );

// Everything in it

interface Walked {
  size: number;
  /** Every folder in it, except those inside packages. */
  folders: Set<string>;
  /** Files with settings, except those of packages. */
  settings: string[];
}

/** Git says é in one way, and the disk may have it in another. */
const same = (path: string): string => path.normalize("NFC");

/** Goes through all of it, and never through a link. Paths are from `top`, without a slash. */
async function walk(top: string, signal: AbortSignal): Promise<Walked> {
  const { dev } = await lstat(top);
  const found: Walked = { size: 0, folders: new Set(), settings: [] };
  /** How many names of a file were found. Its space is only free once all of them are gone. */
  const links = new Map<number, number>();
  const waiting: { path: string; inPackages: boolean }[] = [{ path: "", inPackages: false }];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    signal.throwIfAborted();
    const { path, inPackages } = next;
    const names = await readdir(join(top, path));
    const inner = names.filter((name) => path !== "" || name !== ".git");
    if (
      inner.some((name) => REPOSITORIES.includes(name.toLowerCase())) ||
      BARE.every((name) => inner.includes(name))
    ) {
      const where = path === "" ? "" : `, at ${shown(path)}`;
      throw new Keeps(`another repository or worktree is in it${where}`);
    }
    const all = await Promise.all(names.map((name) => lstat(join(top, path, name))));
    for (const [i, stats] of all.entries()) {
      const name = names[i] as string;
      const at = path === "" ? name : `${path}/${name}`;
      if (stats.dev !== dev) throw new Keeps(`another disk is connected in it, at ${shown(at)}`);
      const space = freedBy(stats, links);
      // On a Mac, packages share their space with the package manager's store.
      if (!inPackages && !PACKAGES.has(name)) found.size += space;
      if (stats.isDirectory()) {
        // Git would delete the rest, and then fail.
        if (!(await isOwn(stats, join(top, at)))) {
          throw new Keeps(`${shown(at)} in it can’t be changed`);
        }
        const isPackages = inPackages || PACKAGES.has(name);
        if (!inPackages) found.folders.add(same(at));
        waiting.push({ path: at, inPackages: isPackages });
      } else if (!inPackages && isSettings(name)) found.settings.push(at);
    }
  }
  return found;
}

const isOwn = async ({ uid, mode }: Stats, path: string): Promise<boolean> =>
  (uid === process.getuid?.() && (mode & 0o700) === 0o700) || isWritable(path);

function freedBy(stats: Stats, links: Map<number, number>): number {
  // Package managers link files to a store that all projects share.
  if (stats.isFile() && stats.nlink > 1) {
    const count = (links.get(stats.ino) ?? 0) + 1;
    links.set(stats.ino, count);
    if (count < stats.nlink) return 0;
  }
  return stats.blocks * 512;
}

// What git says about it

/** Submodules, and files whose changes git was told to overlook. */
async function lookAtTracked(ask: Ask, { top, gitDir }: Git): Promise<void> {
  const { text } = await ask(["ls-files", "-v", "--stage", "-z"]);
  const entries = text.split("\0").slice(0, -1);
  // Git doesn't delete such a worktree, also when they were never fetched.
  if (
    entries.some((entry) => / 160000 /.test(entry.slice(0, 9))) ||
    (await exists(join(gitDir, "modules")))
  ) {
    throw new Keeps("it has submodules");
  }
  for (const entry of entries) {
    // A capital H is a file as usual. Small letters and S are for what git doesn't compare.
    if (!/^[a-zS]/.test(entry)) continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    // One that a sparse checkout left out isn't there.
    if (await isThere(join(top, path))) {
      throw new Keeps(`git was told to overlook changes in its ${shown(path)}`, "file");
    }
  }
}

const isThere = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (error) => {
      if (isMissing(error)) return false;
      throw error;
    },
  );

/** The folders to name, and the files to compare. */
async function findIgnored(
  ask: Ask,
  dir: string,
  { folders, settings }: Walked,
  allowsUnsaved: boolean,
) {
  const { text } = await ask([
    "status",
    ...["--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--no-renames"],
    "--ignore-submodules=dirty",
  ]);
  const all = text.split("\0").slice(0, -1);
  const entries = all.filter((entry) => entry.startsWith("!! "));
  // It was finished, so this is new.
  if (!allowsUnsaved && entries.length < all.length) {
    throw new Keeps("something in it isn’t committed", "file");
  }
  const named: string[] = [];
  const files: string[] = [];
  const inside: string[] = [];
  for (const entry of entries) {
    const path = entry.slice(3).replace(/\/$/, "");
    const name = basename(path);
    const isPackages = PACKAGES.has(name) || isYarns(path);
    const isKnown = isPackages || CACHES.has(name);
    const stats = await lstat(join(dir, path));
    if (!stats.isDirectory()) {
      // Of a link only the link goes, not what it leads to.
      const isNothing = stats.isSymbolicLink() ? isKnown : isMadeAgain(path);
      if (!isNothing) files.push(path);
      continue;
    }
    // Otherwise what is in it wasn't looked at.
    if (!folders.has(same(path))) throw new Error("It came after the look at the rest.");
    if (isPackages) continue;
    inside.push(same(path));
    if (!isKnown) named.push(path);
  }
  const hidden = settings.filter((file) => inside.some((folder) => isWithin(same(file), folder)));
  return { folders: named.sort(), files: [...files, ...hidden] };
}

/** Whether the main checkout has the same in the same place, so that nothing is lost. */
async function isInMain(
  path: string,
  dir: string,
  mainDir: string,
  signal: AbortSignal,
): Promise<boolean> {
  const [own, other] = [join(dir, path), join(mainDir, path)];
  let real: string;
  let stats: Stats;
  try {
    real = await realpath(other);
    // It could lead back here.
    if (isWithin(real, dir)) return false;
    stats = await lstat(real);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  const mine = await lstat(own);
  if (mine.isSymbolicLink()) {
    const target = await realpath(own).catch((error) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (target === real) return true;
    return (
      (await lstat(other)).isSymbolicLink() && (await readlink(own)) === (await readlink(other))
    );
  }
  if (!mine.isFile() || !stats.isFile() || mine.size !== stats.size) return false;
  return hasSameContent(own, real, signal);
}

const PIECE = 256 * 1024;

export async function hasSameContent(
  one: string,
  other: string,
  signal: AbortSignal,
): Promise<boolean> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
  const files = [await open(one, flags)];
  try {
    files.push(await open(other, flags));
    const buffers = files.map(() => Buffer.alloc(PIECE));
    for (let at = 0; ; ) {
      signal.throwIfAborted();
      const [first, second] = await Promise.all(
        files.map(async (file, i) => {
          const buffer = buffers[i] as Buffer;
          return buffer.subarray(0, (await file.read(buffer, 0, PIECE, at)).bytesRead);
        }),
      );
      if (!first || !second?.equals(first)) return false;
      if (first.length === 0) return true;
      at += first.length;
    }
  } finally {
    await Promise.all(files.map((file) => file.close()));
  }
}

/** "its .env.local isn’t the main checkout’s", with the settings first. */
async function ownFiles(files: string[], mainDir: string): Promise<Keeps> {
  const isFirst = (file: string) => (isSettings(basename(file)) ? 0 : 1);
  const [first = "", ...others] = files.sort((a, b) => isFirst(a) - isFirst(b));
  if (others.length > 0) {
    const more = `${others.length} other file${others.length === 1 ? "" : "s"}`;
    return new Keeps(`its ${shown(first)} and ${more} aren’t the main checkout’s`, "file");
  }
  const isOnlyHere = !(await isThere(join(mainDir, first)));
  const why = isOnlyHere ? "isn’t in the main checkout" : "isn’t the main checkout’s";
  return new Keeps(`its ${shown(first)} ${why}`, "file");
}

/** File names can hold codes that would control the terminal. */
const shown = (path: string): string => path.replace(/\p{C}/gu, "?");

// Deleting it

/**
 * Has git delete the folder, as `git worktree remove` does it: without force, so that git
 * refuses when something in it is unsaved. The branch stays. Throws with what git said and what
 * is left, and then nothing else here deletes it.
 */
export async function deleteFolder({ name, dir }: Pick<Checkout, "name" | "dir">): Promise<void> {
  const failed = (said: string, left: string) =>
    new PortmatesError(`Git didn’t delete the folder of ${name}: ${said}\n${left}`);
  const untouched = `Nothing in it was changed, and ${name} wasn’t forgotten.`;
  let result: Ended;
  let git: Git | null;
  try {
    git = await findGit(dir);
    if (git?.mainDir === undefined || git.top !== dir) {
      throw new Error("it isn’t a worktree any more.");
    }
    // Git looks for changes in the worktree, so its settings count as well.
    const signal = AbortSignal.timeout(10_000);
    const { program, begin } = await prepareGit(git.mainDir, signal, [dir]);
    // With another setting it would take what isn't committed along without a word.
    const always = ["-c", "status.showUntrackedFiles=all"];
    result = await runWhole(program, [...always, ...begin, "worktree", "remove", dir]);
  } catch (error) {
    throw failed(error instanceof Error ? error.message : String(error), untouched);
  }
  const { code, said } = result;
  const isLeft = await isThere(dir);
  if (code === 0 && !isLeft) return;
  // It refuses before it changes anything, and forgets a worktree once it began to delete it.
  if (code === REFUSED && isLeft && (await exists(join(git.gitDir, "HEAD")))) {
    throw failed(said, untouched);
  }
  throw failed(
    said,
    isLeft
      ? `A part of it may be gone. The rest is in ${shown(dir)}: look at it, and delete it ` +
          `yourself. ${name} wasn’t forgotten.`
      : `The folder is gone all the same, but ${name} wasn’t forgotten. Do that with ` +
          `\`portmates forget ${name}\`.`,
  );
}

/** Git's exit code when it can't do what it was asked. */
const REFUSED = 128;

interface Ended {
  /** Null when a signal ended it. */
  code: number | null;
  said: string;
}

/**
 * Lets git do something that must not be cut off: a ctrl-c or a time limit would leave half a
 * folder. So it has none unless `signal` is given, and a process group of its own.
 */
export function runWhole(
  program: string,
  args: string[],
  { env = gitEnvironment(), signal }: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: "/",
      env,
      ...(signal && { signal }),
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let text = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (more: string) => {
      text = (text + more).slice(0, 2000);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      const how = signal === null ? `it ended with ${code}` : `it was ended by ${signal}`;
      resolve({ code, said: text.trim().replace(/^(fatal|error): /gm, "") || `${how}.` });
    });
  });
}
