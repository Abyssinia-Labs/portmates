import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { exists, findGit, isObject, upwards } from "./config.ts";
import type { Checkout } from "./types.ts";

/** Dependencies that have to be installed before a project can start as it should. */
export interface MissingDependencies {
  /** Where to install them: the folder with the lockfile. */
  dir: string;
  /** Installs what the lockfile says, and leaves the lockfile as it is. */
  install: string[];
  /** It is a linked worktree, which can get the main checkout's packages without a word. */
  worktree: boolean;
}

/** Where a project's packages belong, whether they are there or not. */
export interface PackagePlace extends MissingDependencies {
  lockfile: string;
}

/** Lockfiles and what they belong to. The first one that is there counts. */
const LOCKFILES: [file: string, manager: string, install: string[]][] = [
  ["bun.lock", "bun", ["bun", "install", "--frozen-lockfile"]],
  ["bun.lockb", "bun", ["bun", "install", "--frozen-lockfile"]],
  ["pnpm-lock.yaml", "pnpm", ["pnpm", "install", "--frozen-lockfile"]],
  ["yarn.lock", "yarn", ["yarn", "install", "--immutable"]],
  ["package-lock.json", "npm", ["npm", "ci"]],
  ["npm-shrinkwrap.json", "npm", ["npm", "ci"]],
];

const lockfileIn = (files: string[]) => LOCKFILES.find(([file]) => files.includes(file));

/** The package manager that a folder with these files uses. */
export const managerFor = (files: string[]): string => lockfileIn(files)?.[1] ?? "npm";

/** The one that the project around this folder uses. Null without a package.json. Never throws. */
export async function managerOf(dir: string): Promise<string | null> {
  try {
    const last = (await findGit(dir))?.top ?? dir;
    const place = await findLockfile(dir, last);
    if (place) return place.manager;
    for (const folder of upwards(dir, last)) {
      if (await exists(join(folder, "package.json"))) return managerFor([]);
    }
  } catch {
    // It can't be read. The advice is only left out then.
  }
  return null;
}

/**
 * Whether a project has a lockfile and dependencies, but none of them installed.
 * In a monorepo that is about the top folder, which has the lockfile. Null when
 * nothing is missing, and when it can't tell. Starts no programs, and never throws.
 */
export async function missingDependencies({
  dir,
}: Pick<Checkout, "dir">): Promise<MissingDependencies | null> {
  try {
    // Without a package.json of its own, it isn't what the lockfile is for.
    if (!(await exists(join(dir, "package.json")))) return null;
    const git = await findGit(dir);
    const place = await findLockfile(dir, git?.top ?? dir);
    if (!place) return null;
    const { top, files, install } = place;
    // Yarn's Plug'n'Play has no node_modules.
    if (files.includes(".pnp.cjs") || files.includes(".pnp.js")) return null;
    if (files.includes("node_modules") && (await hasPackages(join(top, "node_modules")))) {
      return null;
    }
    const dirs = top === dir ? [dir] : [dir, top];
    const need = await Promise.all(dirs.map(hasDependencies));
    if (!need.includes(true) && !(await isPnpmWorkspace(top, files))) return null;
    return { dir: top, install, worktree: git?.mainDir !== undefined };
  } catch {
    return null; // Something can't be read. That is no reason to keep a project from starting.
  }
}

/** Null without a lockfile. Never throws. */
export async function findPackagePlace(dir: string): Promise<PackagePlace | null> {
  try {
    const git = await findGit(dir);
    const place = await findLockfile(dir, git?.top ?? dir);
    if (!place) return null;
    const { top, install, lockfile } = place;
    return { dir: top, install, lockfile, worktree: git?.mainDir !== undefined };
  } catch {
    return null;
  }
}

/** The nearest folder with a lockfile, from `dir` up to `last`. */
async function findLockfile(dir: string, last: string) {
  for (const top of upwards(dir, last)) {
    const files = await readdir(top);
    const found = lockfileIn(files);
    if (!found) continue;
    const [lockfile, manager, usual] = found;
    const isClassic = manager === "yarn" && (await isYarnClassic(top));
    const install = isClassic ? ["yarn", "install", "--frozen-lockfile"] : usual;
    return { top, files, lockfile, manager, install };
  }
  return null;
}

/** What package managers leave there, even when they put no package at the top. */
const MARKS = [
  ".bun",
  ".pnpm",
  ".modules.yaml",
  ".package-lock.json",
  ".yarn-integrity",
  ".yarn-state.yml",
];

/** A tool that ran without an install leaves a node_modules too, with only its cache: ".vite". */
const hasPackages = async (dir: string): Promise<boolean> =>
  (await readdir(dir)).some((file) => !file.startsWith(".") || MARKS.includes(file));

/** With workspaces, each of them gets a link there, so an install always leaves something. */
async function hasDependencies(dir: string): Promise<boolean> {
  const content: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  if (!isObject(content)) return false;
  const { dependencies, devDependencies, workspaces } = content;
  return [dependencies, devDependencies, workspaces].some(
    (list) => typeof list === "object" && list !== null && Object.keys(list).length > 0,
  );
}

/** pnpm lists its workspaces in a file of its own, which can also hold only settings. */
const isPnpmWorkspace = async (dir: string, files: string[]): Promise<boolean> =>
  files.includes("pnpm-workspace.yaml") &&
  /^packages:/m.test(await readFile(join(dir, "pnpm-workspace.yaml"), "utf8"));

/** Version 1 says so in its first lines, and doesn't know --immutable. */
async function isYarnClassic(dir: string): Promise<boolean> {
  const file = await open(join(dir, "yarn.lock"));
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(500), 0, 500, 0);
    return buffer.toString("utf8", 0, bytesRead).includes("yarn lockfile v1");
  } finally {
    await file.close();
  }
}
