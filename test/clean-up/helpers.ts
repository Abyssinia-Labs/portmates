import { execFileSync } from "node:child_process";
import { readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Host } from "../../src/clean-up/index.ts";
import type { Repository } from "../../src/clean-up/worktrees.ts";
import { findGit } from "../../src/config.ts";
import { openRegistry } from "../../src/registry.ts";
import { type Place, repositories } from "../finished/helpers.ts";

export const DAY = 24 * 3600_000;

export interface Yard extends Place {
  host: Host;
  repository: Repository;
  /** The projects that run. */
  running: Set<string>;
  /** The ones whose window is open. */
  open: Set<string>;
  /** What was forgotten, in order. */
  forgotten: string[];
  /** Makes a worktree and its branch look as if nobody used them for this many days. */
  age(name: string, days: number): Promise<void>;
  /** What git prints in the main checkout. */
  read(...args: string[]): string;
  branches(): string[];
}

/** A shop with a remote, whose main checkout is registered. */
export async function yard(t: TestContext): Promise<Yard> {
  const place = repositories(t);
  const registry = openRegistry();
  const running = new Set<string>();
  const open = new Set<string>();
  const forgotten: string[] = [];
  await registry.ensure(place.shop);
  const read = (...args: string[]) => readGit(place.shop, ...args);
  return {
    ...place,
    running,
    open,
    forgotten,
    read,
    repository: { top: place.shop, name: "shop" },
    host: {
      registry,
      isRunning: ({ name }) => running.has(name),
      isWindowOpen: async (name) => open.has(name),
      forget: async (name) => {
        forgotten.push(name);
        await registry.remove(name);
      },
    },
    async age(name, days) {
      const dir = join(place.root, name);
      const at = new Date(Date.now() - days * DAY);
      const git = await findGit(dir);
      if (!git) throw new Error(`${dir} isn't a worktree.`);
      for (const file of ["HEAD", "index", "logs/HEAD"]) utimesSync(join(git.gitDir, file), at, at);
      ageFiles(dir, at);
    },
    branches: () => read("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n"),
  };
}

/** Without what a project's own settings on this Mac would change. */
export const readGit = (dir: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  }).trim();

function ageFiles(dir: string, at: Date): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) ageFiles(path, at);
    else if (name !== ".git") utimesSync(path, at, at);
  }
}
