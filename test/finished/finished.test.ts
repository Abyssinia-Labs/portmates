import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { areFinished, isFinished, watchFinished } from "../../src/finished.ts";
import type { Checkout, ProjectStatus } from "../../src/types.ts";
import { folder, git, tempFolder } from "../registry/helpers.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const commit = (dir: string, file: string, text: string, message = file): void => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join("");

interface Place {
  root: string;
  shop: string;
  remote: string;
  /** A worktree on a new branch. */
  worktree(name: string, ...args: string[]): string;
}

/** A repository with a remote, as after `git clone`. */
function repositories(t: TestContext): Place {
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

/** A checkout that ran three days ago, unless something else is said. */
const checkoutOf = ({ shop }: Pick<Place, "shop">, dir: string, more: object = {}): Checkout => ({
  name: "shop-fix",
  dir,
  mainDir: shop,
  ports: [{ app: "web", publicPort: 3000, privatePort: 42000 }],
  run: null,
  lastRun: {
    command: ["vite"],
    cwd: dir,
    background: true,
    failed: false,
    startedAt: Date.now() - 4 * DAY,
    endedAt: Date.now() - 3 * DAY,
  },
  ...more,
});

const MERGED = { main: "main" };

/** Merges a branch into main as one commit, at the remote's side, and deletes it there. */
function squash({ shop }: Place, branch: string): void {
  git(shop, "merge", "-q", "--squash", branch);
  git(shop, "commit", "-q", "-m", `${branch} (#1)`);
  git(shop, "push", "-q");
  git(shop, "push", "-q", "origin", "--delete", branch);
}

test("a worktree whose commits are in main is finished", async (t) => {
  const place = repositories(t);
  const { shop, worktree } = place;
  const dir = worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  assert.deepEqual(await verdict(), MERGED, "one without commits of its own, after two days");
  commit(dir, "new.txt", "new\n");
  assert.equal(await verdict(), false);
  git(shop, "merge", "-q", "--no-ff", "-m", "merge", "fix");
  assert.equal(await verdict(), false, "main as it was last fetched is what counts");
  git(shop, "push", "-q");
  assert.deepEqual(await verdict(), MERGED);
  git(dir, "checkout", "-q", "--detach");
  assert.deepEqual(await verdict(), MERGED, "a detached HEAD that is in main");
  commit(dir, "more.txt", "more\n");
  assert.equal(await verdict(), false, "a detached HEAD that isn't");
});

test("what isn't committed keeps a worktree from being finished", async (t) => {
  const place = repositories(t);
  const dir = place.worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  writeFileSync(join(dir, "notes.txt"), "mine\n");
  assert.equal(await verdict(), false, "an untracked file");
  git(dir, "config", "status.showUntrackedFiles", "no");
  assert.equal(await verdict(), false, "also when git was told not to show those");
  rmSync(join(dir, "notes.txt"));
  assert.deepEqual(await verdict(), MERGED);

  appendFileSync(join(dir, "list.txt"), "changed\n");
  assert.equal(await verdict(), false, "a changed file");
  git(dir, "add", "-A");
  assert.equal(await verdict(), false, "a staged one");
  git(dir, "reset", "-q", "--hard");
  assert.deepEqual(await verdict(), MERGED);

  writeFileSync(join(place.shop, ".git/info/exclude"), "*.log\n");
  writeFileSync(join(dir, "dev.log"), "");
  assert.deepEqual(await verdict(), MERGED, "an ignored one doesn't matter");
});

test("a merge or a rebase under way keeps it, although nothing looks changed", async (t) => {
  const place = repositories(t);
  const dir = place.worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  const own = join(place.shop, ".git/worktrees/fix");
  writeFileSync(join(own, "MERGE_HEAD"), "");
  assert.equal(await verdict(), false);
  rmSync(join(own, "MERGE_HEAD"));
  mkdirSync(join(own, "rebase-merge"));
  assert.equal(await verdict(), false);
  rmSync(join(own, "rebase-merge"), { recursive: true });
  assert.deepEqual(await verdict(), MERGED);
});

test("squashed into main, with its remote branch deleted, is finished", async (t) => {
  const place = repositories(t);
  const { shop, worktree } = place;
  const dir = worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  commit(dir, "list.txt", LINES.replace("line 25", "line 25, better"), "one");
  commit(dir, "a file.bin", "\0\x01\xff", "two");
  git(dir, "push", "-q", "-u", "origin", "fix");
  assert.equal(await verdict(), false, "only pushed");
  // Something else changes higher up in the same file meanwhile.
  commit(shop, "list.txt", `first\n${LINES}`, "other");
  squash(place, "fix");
  assert.deepEqual(await verdict(), MERGED);
  commit(shop, "later.txt", "later\n");
  git(shop, "push", "-q");
  assert.deepEqual(await verdict(), MERGED, "also after main went on");
});

test("a commit after the last push keeps it, when its remote branch is gone too", async (t) => {
  const place = repositories(t);
  const { worktree } = place;
  for (const [name, file, text] of [
    ["words", "list.txt", LINES.replace("line 3\n", "line three\n")],
    // Only spaces, which some ways of comparing leave out.
    ["spaces", "spaces.txt", "  a\n"],
    ["binary", "picture.bin", "\0\x02"],
    ["added", "forgotten.txt", "forgotten\n"],
  ] as const) {
    const dir = worktree(name);
    commit(dir, "spaces.txt", `a\n${name}\n`);
    commit(dir, "picture.bin", `\0\x01${name}`);
    git(dir, "push", "-q", "-u", "origin", name);
    squash(place, name);
    const verdict = () => isFinished(checkoutOf(place, dir));
    assert.deepEqual(await verdict(), MERGED, name);
    commit(dir, file, text, "after the push");
    assert.equal(await verdict(), false, name);
    git(place.shop, "rm", "-q", "spaces.txt", "picture.bin");
    git(place.shop, "commit", "-q", "-m", "clean up");
    git(place.shop, "push", "-q");
  }
});

test("a deleted remote branch is no proof by itself", async (t) => {
  const place = repositories(t);
  const { shop, remote, worktree } = place;
  // Closed without being merged: what was pushed is nowhere else now.
  const closed = worktree("closed");
  commit(closed, "idea.txt", "idea\n");
  git(closed, "push", "-q", "-u", "origin", "closed");
  // Merged into another branch, which is still there.
  const part = worktree("part");
  commit(part, "part.txt", "part\n");
  git(part, "push", "-q", "-u", "origin", "part");
  git(part, "push", "-q", "origin", "part:whole");
  git(remote, "branch", "-q", "-D", "closed", "part");
  assert.equal(await isFinished(checkoutOf(place, closed)), false, "not fetched yet");
  git(shop, "fetch", "-q", "--prune");
  assert.equal(await isFinished(checkoutOf(place, closed)), false);
  assert.deepEqual(await isFinished(checkoutOf(place, part)), { main: null });
  commit(part, "more.txt", "more\n");
  assert.equal(await isFinished(checkoutOf(place, part)), false, "a commit after the push");
  // Never pushed, so nothing at the remote was deleted.
  const alone = worktree("alone");
  commit(alone, "alone.txt", "alone\n");
  assert.equal(await isFinished(checkoutOf(place, alone)), false);
});

test("which branch is the main one", async (t) => {
  const place = repositories(t);
  const { shop, worktree } = place;
  const dir = worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  git(shop, "push", "-q", "origin", "main:develop");
  git(shop, "remote", "set-head", "origin", "develop");
  assert.deepEqual(await verdict(), { main: "develop" });
  git(shop, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/not-there");
  assert.deepEqual(await verdict(), MERGED, "a HEAD that leads nowhere is left out");
  git(shop, "remote", "remove", "origin");
  assert.deepEqual(await verdict(), MERGED, "the local one, without a remote");
  commit(dir, "new.txt", "new\n");
  assert.equal(await verdict(), false);
  git(shop, "branch", "-q", "-m", "main", "production");
  git(dir, "reset", "-q", "--hard", "production");
  assert.equal(await verdict(), false, "none has a usual name");
});

test("it has to be left alone for two days first", async (t) => {
  const place = repositories(t);
  const dir = place.worktree("fix");
  const now = Date.now();
  const ran = (startedAt: number, endedAt?: number) => ({
    lastRun: {
      ...checkoutOf(place, dir).lastRun,
      startedAt,
      endedAt,
    },
  });
  const cases: [string, object, Awaited<ReturnType<typeof isFinished>>][] = [
    ["started and stopped before that", ran(now - 9 * DAY, now - 2 * DAY - HOUR), MERGED],
    ["stopped since", ran(now - 9 * DAY, now - 2 * DAY + HOUR), false],
    ["its end isn't known", ran(now - 3 * DAY), MERGED],
    ["never ran, and registered long ago", { lastRun: undefined, registeredAt: 1 }, MERGED],
    ["never ran, and is new", { lastRun: undefined, registeredAt: now - DAY }, false],
    ["never ran, and since when isn't known", { lastRun: undefined }, null],
    ["starts at login", { autostart: true }, false],
    ["the main checkout", { mainDir: undefined }, null],
  ];
  for (const [what, more, expected] of cases) {
    assert.deepEqual(await isFinished(checkoutOf(place, dir, more)), expected, what);
  }
});

test("when git can't tell, it isn't finished", async (t) => {
  const place = repositories(t);
  const { root, shop, worktree } = place;
  const dir = worktree("fix");
  const verdict = (of = dir, limit?: number) =>
    isFinished(checkoutOf(place, of), limit === undefined ? {} : { limit });
  assert.deepEqual(await verdict(), MERGED);
  assert.equal(await verdict(dir, 0), null, "no time");
  assert.equal(await verdict(join(root, "not-there")), null);
  assert.equal(await verdict(shop), null, "not a worktree");

  const before = process.env.PATH;
  t.after(() => {
    process.env.PATH = before;
  });
  const bin = folder(root, "bin");
  process.env.PATH = bin;
  assert.equal(await verdict(), null, "no git");
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexec /bin/sleep 600\n");
  chmodSync(join(bin, "git"), 0o755);
  assert.equal(await verdict(dir, 100), null, "a git that never answers");
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'fatal: broken' >&2\nexit 128\n");
  assert.equal(await verdict(), null, "a git that fails");
  process.env.PATH = before;

  const empty = worktree("empty", "--orphan", "-b", "empty");
  assert.equal(await verdict(empty), null, "a branch without a commit");
  // Inside the main checkout, git would answer for that one.
  const inside = join(shop, "inside");
  git(shop, "worktree", "add", "-q", "-b", "inside", inside);
  assert.deepEqual(await verdict(inside), MERGED);
  rmSync(join(inside, ".git"));
  assert.equal(await verdict(inside), null, "no longer a worktree");
});

test("a repository inside it can't be judged", async (t) => {
  const place = repositories(t);
  const { shop, remote, worktree } = place;
  git(shop, "-c", "protocol.file.allow=always", "submodule", "add", "-q", remote, "part");
  git(shop, "commit", "-q", "-m", "part");
  git(shop, "push", "-q");
  const dir = worktree("fix");
  const verdict = () => isFinished(checkoutOf(place, dir));
  assert.deepEqual(await verdict(), MERGED, "it was never fetched here");
  git(dir, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  assert.equal(await verdict(), null);
});

test("nothing that the repository names runs, and nothing in it changes", async (t) => {
  const place = repositories(t);
  const { root, shop, worktree } = place;
  commit(shop, ".gitattributes", "*.txt filter=spy diff=spy merge=spy\n");
  git(shop, "push", "-q");
  const dir = worktree("fix");
  commit(dir, "new.txt", "new\n");
  git(dir, "push", "-q", "-u", "origin", "fix");
  squash(place, "fix");

  const spy = join(root, "spy");
  writeFileSync(spy, `#!/bin/sh\necho "$0 $@" >> ${join(root, "spied")}\ncat\n`);
  chmodSync(spy, 0o755);
  const hooks = folder(root, "hooks");
  for (const name of ["post-index-change", "reference-transaction", "post-checkout"]) {
    writeFileSync(join(hooks, name), `#!/bin/sh\necho ${name} >> ${join(root, "spied")}\n`);
    chmodSync(join(hooks, name), 0o755);
  }
  for (const [name, value] of [
    ["core.fsmonitor", spy],
    ["core.hooksPath", hooks],
    ["core.pager", spy],
    ["core.sshCommand", spy],
    ["pager.status", "true"],
    ["filter.spy.clean", spy],
    ["filter.spy.smudge", spy],
    ["filter.spy.required", "true"],
    ["filter.other.process", spy],
    ["diff.external", spy],
    ["diff.spy.command", spy],
    ["diff.spy.textconv", spy],
    ["log.showSignature", "true"],
    ["gpg.program", spy],
  ] as const) {
    git(shop, "config", name, value);
  }
  // So that git has to look into the file again.
  const file = join(dir, "new.txt");
  writeFileSync(file, "new\n");
  const spied = join(root, "spied");
  // It does run them when nothing keeps it from that. Otherwise this would prove nothing.
  execFileSync("git", ["status"], { cwd: dir, stdio: "pipe" });
  assert.ok(existsSync(spied));
  rmSync(spied);
  writeFileSync(file, "new\n");

  const own = join(shop, ".git/worktrees/fix");
  const state = () =>
    [own, join(shop, ".git"), join(shop, ".git/objects")].flatMap((place) =>
      readdirSync(place).map((name) => {
        const { mtimeMs, size, ino } = statSync(join(place, name));
        return `${place}/${name} ${mtimeMs} ${size} ${ino}`;
      }),
    );
  const before = state();
  assert.deepEqual(await isFinished(checkoutOf(place, dir)), MERGED);
  assert.equal(existsSync(spied), false);
  assert.deepEqual(state(), before);
});

test("GIT_DIR and the like of whoever started this don't lead it elsewhere", async (t) => {
  const place = repositories(t);
  const dir = place.worktree("fix");
  commit(dir, "new.txt", "new\n");
  process.env.GIT_DIR = join(place.shop, ".git");
  t.after(() => {
    delete process.env.GIT_DIR;
  });
  assert.equal(await isFinished(checkoutOf(place, dir)), false);
});

const statusOf = (checkout: Checkout, more: Partial<ProjectStatus> = {}): ProjectStatus => ({
  checkout,
  state: "stopped",
  branch: "fix",
  ...more,
});

test("the watch asks once, for those that can be finished, and gives all answers together", async () => {
  const at = (name: string, more: object = {}) => ({
    ...checkoutOf({ shop: "/shop" }, `/${name}`, more),
    name,
  });
  const asked: string[][] = [];
  let answer: (() => void) | undefined;
  const watch = watchFinished((checkouts) => {
    asked.push(checkouts.map(({ name }) => name));
    return new Promise((resolve) => {
      answer = () => resolve(checkouts.map(({ name }) => (name === "b" ? false : MERGED)));
    });
  });
  const all = [
    statusOf(at("a")),
    statusOf(at("b")),
    statusOf(at("c"), { state: "failed" }),
    statusOf(at("runs"), { state: "ready" }),
    statusOf(at("gone"), { gone: true }),
    statusOf(at("new", { lastRun: undefined, registeredAt: Date.now() })),
    statusOf(at("login", { autostart: true })),
    statusOf(at("main", { mainDir: undefined })),
  ];
  assert.equal(watch.of(all).size, 0, "it doesn't wait");
  assert.equal(watch.of(all).size, 0);
  assert.deepEqual(asked, [["a", "b", "c"]]);
  answer?.();
  await new Promise(setImmediate);
  assert.deepEqual([...watch.of(all).keys()], ["a", "c"]);
  assert.equal(asked.length, 1, "it isn't asked again");

  // Another branch there, so what was found about it may be wrong.
  const [first, ...others] = all;
  assert.ok(first);
  const changed = [{ ...first, branch: "next" }, ...others];
  assert.deepEqual([...watch.of(changed).keys()], ["c"]);
  assert.deepEqual(asked[1], ["a"]);
  answer?.();
  await new Promise(setImmediate);
  assert.deepEqual([...watch.of(changed).keys()], ["a", "c"]);
  assert.deepEqual([...watch.of([{ ...first, state: "ready" }]).keys()], [], "it runs again");
});

test("closing the watch ends what git is still doing", async (t) => {
  const place = repositories(t);
  const dir = place.worktree("fix");
  const closing = new AbortController();
  const verdicts = areFinished([checkoutOf(place, dir)], closing.signal);
  closing.abort();
  assert.deepEqual(await verdicts, [null]);
});
