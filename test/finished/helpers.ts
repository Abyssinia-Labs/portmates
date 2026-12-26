import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { folder, git, tempFolder } from "../registry/helpers.ts";

export const commit = (dir: string, file: string, text: string, message = file): void => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

export const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join("");

export interface Place {
  root: string;
  shop: string;
  remote: string;
  /** A worktree on a new branch. */
  worktree(name: string, ...args: string[]): string;
}

/** A repository with a remote, as after `git clone`. */
export function repositories(t: TestContext): Place {
  const root = tempFolder(t);
  const home = process.env.HOME;
  // Without the settings of whoever runs this.
  process.env.HOME = folder(root, "person");
  t.after(() => {
    process.env.HOME = home;
  });
  const remote = join(root, "remote.git");
  const shop = folder(root, "shop");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(shop, "init", "-q", "-b", "main");
  commit(shop, "list.txt", LINES);
  git(shop, "remote", "add", "origin", remote);
  git(shop, "push", "-q", "-u", "origin", "main");
  git(shop, "remote", "set-head", "origin", "main");
  return {
    root,
    shop,
    remote,
    worktree(name, ...args) {
      const dir = join(root, name);
      git(shop, "worktree", "add", "-q", ...(args.length > 0 ? args : ["-b", name]), dir);
      return dir;
    },
  };
}
