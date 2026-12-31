/**
 * What clean-up remembers: how it went last for each project, and what was said about a
 * worktree. One small file for each, written in one step.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exists, isObject } from "../config.ts";
import type { Unsaved } from "../finished.ts";
import { cleanUpDir } from "../paths.ts";
import type { LeftProgram } from "./worktrees.ts";

/** What somebody said about one worktree. */
export interface Mark {
  dir: string;
  /** Its work is done, as of this commit. It doesn't have to rest then. */
  done?: { commit: string; at: number };
  /** A person doesn't want to be asked about it. */
  quiet?: true;
}

/** A worktree that needs a person, as it was found. */
export interface NeedsYou {
  dir: string;
  name: string;
  usedAt: number;
  unsaved: Unsaved[];
  missing: number;
  programs: LeftProgram[];
  branch: string | null;
  /** The main branch's name, "main". */
  main: string;
}

/** How the last clean-up of one project went. */
export interface Report {
  /** The main checkout's folder. */
  top: string;
  name: string;
  at: number;
  /** How many worktrees and other branches went. */
  worktrees: number;
  branches: number;
  /** In bytes. */
  freed: number;
  needs: NeedsYou[];
  /** What didn't work, for the person. */
  problems: string[];
}

const fileOf = (kind: "marks" | "reports", dir: string): string =>
  join(cleanUpDir(), kind, `${createHash("sha256").update(dir).digest("hex").slice(0, 32)}.json`);

async function writeRecord(file: string, value: unknown): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, file);
}

async function readRecords<T>(
  kind: "marks" | "reports",
  isRecord: (value: Record<string, unknown>) => boolean,
): Promise<T[]> {
  const dir = join(cleanUpDir(), kind);
  const names = await readdir(dir).catch(() => []);
  const found = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name): Promise<T[]> => {
        try {
          const value: unknown = JSON.parse(await readFile(join(dir, name), "utf8"));
          return isObject(value) && isRecord(value) ? [value as T] : [];
        } catch {
          return [];
        }
      }),
  );
  return found.flat();
}

/** By the folder of the worktree. */
export async function readMarks(): Promise<Map<string, Mark>> {
  const marks = await readRecords<Mark>("marks", ({ dir }) => typeof dir === "string");
  return new Map(marks.map((mark) => [mark.dir, mark]));
}

export const writeMark = (mark: Mark): Promise<void> =>
  writeRecord(fileOf("marks", mark.dir), mark);

export const dropMark = (dir: string): Promise<void> => rm(fileOf("marks", dir), { force: true });

/** By the folder of the main checkout. A worktree that is gone doesn't need anybody any more. */
export async function readReports(): Promise<Map<string, Report>> {
  const reports = await readRecords<Report>(
    "reports",
    ({ top, at, needs }) =>
      typeof top === "string" && typeof at === "number" && Array.isArray(needs),
  );
  const marks = await readMarks();
  const current = await Promise.all(
    reports.map(async (report): Promise<[string, Report]> => {
      const isThere = await Promise.all(
        report.needs.map(({ dir }) => exists(dir).catch(() => true)),
      );
      const needs = report.needs.filter(({ dir }, i) => isThere[i] && !marks.get(dir)?.quiet);
      return [report.top, { ...report, needs }];
    }),
  );
  return new Map(current);
}

export const writeReport = (report: Report): Promise<void> =>
  writeRecord(fileOf("reports", report.top), report);

/** Marks of worktrees that are gone only take up space. */
export async function dropOldMarks(): Promise<void> {
  for (const { dir } of (await readMarks()).values()) {
    if (!(await exists(dir).catch(() => true))) await dropMark(dir);
  }
}
