/**
 * What was cleaned up and can still be brought back. Each one has a folder of its own with its
 * record and its files, which can hold keys: nobody else can read them, and they go after
 * `KEPT_DAYS`. A hidden ref keeps its commits from being tidied away by git.
 */
import { randomBytes } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { exists, isMissing, isObject } from "../config.ts";
import { cleanUpDir } from "../paths.ts";
import type { Setup } from "../types.ts";
import { PACKAGES } from "../worktree-folder.ts";
import { type Change, openChanges } from "./git.ts";

export const KEPT_DAYS = 7;
const DAY_MS = 24 * 3600_000;

/** A local branch, with where it follows one at the remote. */
export interface Branch {
  name: string;
  commit: string;
  remote?: string;
  /** "refs/heads/fix-login" */
  merge?: string;
}

interface Kept {
  version: 1;
  id: string;
  /** When it was cleaned up. */
  at: number;
  /** The main checkout, and what it was called. */
  mainDir: string;
  main: string;
}

export interface KeptWorktree extends Kept {
  kind: "worktree";
  name: string;
  dir: string;
  commit: string;
  /** The branch that holds its work, "main". Null: its own commits aren't in one. */
  isIn: string | null;
  /** The branch that was checked out. */
  branch: Branch | null;
  /** Without packages, in bytes. */
  size: number;
  /** The files and folders that were kept, as paths in the worktree. */
  files: string[];
  /** Those of them to name: the main checkout doesn't have them. */
  own: string[];
  /** Files of git's that were deleted there and not committed. */
  deleted: string[];
  /** Git's settings for only this worktree, as they stood in its file. Some apps write one. */
  settings?: string;
  /** Portmates knew it, with this choice of what starts. */
  registered?: { setup?: Setup };
}

export interface KeptBranches extends Kept {
  kind: "branches";
  branches: Branch[];
}

export type KeptItem = KeptWorktree | KeptBranches;

const keptDir = (): string => join(cleanUpDir(), "kept");
const itemDir = (id: string): string => join(keptDir(), id);
export const filesDir = ({ id }: Pick<Kept, "id">): string => join(itemDir(id), "files");
const refOf = (id: string, index?: number): string =>
  `refs/portmates/kept/${id}${index === undefined ? "" : `/${index}`}`;

export const keptUntil = ({ at }: Pick<Kept, "at">): number => at + KEPT_DAYS * DAY_MS;

/** A name for a new one that sorts by time. */
export const newId = (now = Date.now()): string =>
  `${now.toString(36)}-${randomBytes(4).toString("hex")}`;

const isId = (name: string): boolean => /^[a-z0-9]+-[a-f0-9]{8}$/.test(name);

/** The latest first. What can't be read is left out. */
export async function readKept(): Promise<KeptItem[]> {
  const names = await readdir(keptDir()).catch((error) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const items = await Promise.all(names.filter(isId).map(readItem));
  return items.flatMap((item) => item ?? []).sort((a, b) => b.at - a.at);
}

async function readItem(id: string): Promise<KeptItem | null> {
  try {
    const item: unknown = JSON.parse(await readFile(join(itemDir(id), "item.json"), "utf8"));
    const isItem =
      isObject(item) &&
      item.version === 1 &&
      item.id === id &&
      typeof item.at === "number" &&
      typeof item.mainDir === "string" &&
      typeof item.main === "string" &&
      (item.kind === "branches" ? Array.isArray(item.branches) : item.kind === "worktree");
    return isItem ? (item as unknown as KeptItem) : null;
  } catch {
    return null;
  }
}

/** Holds its commits and writes its record. Its files have to be there already. */
export async function keep(item: KeptItem): Promise<void> {
  await makePrivate(itemDir(item.id));
  const change = await openChanges(item.mainDir);
  for (const [ref, commit] of refsOf(item)) await change(["update-ref", ref, commit]);
  const file = join(itemDir(item.id), "item.json");
  await writeFile(`${file}.tmp`, `${JSON.stringify(item, null, 2)}\n`, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

const refsOf = (item: KeptItem): [string, string][] =>
  item.kind === "worktree"
    ? [[refOf(item.id), item.commit]]
    : item.branches.map(({ commit }, i) => [refOf(item.id, i), commit]);

/** Deletes what was kept, for good. */
export async function drop(item: KeptItem): Promise<void> {
  if (await exists(item.mainDir)) {
    const change = await openChanges(item.mainDir).catch(() => null);
    await dropRefs(change, item);
  }
  await dropFiles(item.id);
}

async function dropRefs(change: Change | null, item: KeptItem): Promise<void> {
  // One that isn't there any more is fine, and none of them is worth failing for.
  for (const [ref] of refsOf(item)) await change?.(["update-ref", "-d", ref]).catch(() => {});
}

export async function dropFiles(id: string): Promise<void> {
  if (!isId(id)) throw new Error(`${id} isn't the name of something that was kept.`);
  await rm(itemDir(id), { recursive: true, force: true });
}

/** Deletes everything whose time is over, also what a clean-up that was cut off left. */
export async function dropExpired(now = Date.now()): Promise<void> {
  const items = await readKept();
  for (const item of items) if (keptUntil(item) <= now) await drop(item);
  const known = new Set(items.map(({ id }) => id));
  const names = await readdir(keptDir()).catch(() => []);
  for (const id of names.filter((name) => isId(name) && !known.has(name))) {
    const at = Number.parseInt(id, 36);
    if (at + KEPT_DAYS * DAY_MS <= now) await dropFiles(id);
  }
}

/**
 * Copies these files and folders out of a worktree. On a Mac's disk the copies take no space
 * until one of the two changes. Packages in them stay behind. Returns how large they are.
 */
export async function keepFiles(id: string, dir: string, paths: string[]): Promise<number> {
  await makePrivate(filesDir({ id }));
  let size = 0;
  for (const path of paths) {
    await copy(join(dir, path), join(filesDir({ id }), path), (bytes) => {
      size += bytes;
    });
  }
  return size;
}

/** Puts them back where they were. */
export async function returnFiles(item: KeptWorktree, paths = item.files): Promise<void> {
  for (const path of paths) await copy(join(filesDir(item), path), join(item.dir, path));
}

async function copy(from: string, to: string, count?: (bytes: number) => void): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await cp(from, to, {
    recursive: true,
    force: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (source) => {
      if (PACKAGES.has(basename(source))) return false;
      const stats = lstatSync(source);
      if (stats.isFile()) count?.(stats.blocks * 512);
      // A socket or a pipe is nothing without the program that made it.
      return stats.isFile() || stats.isDirectory() || stats.isSymbolicLink();
    },
  });
}

async function makePrivate(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // The folder above may be from somebody's own hand.
  await chmod(cleanUpDir(), 0o700);
}
