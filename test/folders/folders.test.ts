import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Checkout, PortmatesError } from "../../src/types.ts";
import { programsIn } from "../../src/working-folders.ts";
import {
  type Deletable,
  deleteFolder,
  type Look,
  lookAtFolder,
  stays,
  workingIn,
} from "../../src/worktree-folder.ts";
import { commit, repositories } from "../finished/helpers.ts";
import { folder, git } from "../registry/helpers.ts";

const IGNORED = ["node_modules", ".env*", ".convex/", ".wrangler/", ".next/", "*.log", "data"];

const checkoutOf = (shop: string, dir: string, name = "shop-fix"): Checkout => ({
  name,
  dir,
  mainDir: shop,
  ports: [{ app: "web", publicPort: 3000, privatePort: 42000 }],
  run: null,
});

/** shop, and a worktree of it, with some files that git ignores. */
function setUp(t: TestContext) {
  const place = repositories(t);
  const { shop, worktree } = place;
  mkdirSync(join(shop, "packages/web"), { recursive: true });
  writeFileSync(join(shop, "packages/web/page.txt"), "page\n");
  commit(shop, ".gitignore", `${IGNORED.join("\n")}\n`);
  git(shop, "push", "-q");
  const dir = worktree("fix");
  const checkout = checkoutOf(shop, dir);
  const put = (path: string, text = "x\n", top = dir) => {
    folder(join(top, path, ".."));
    writeFileSync(join(top, path), text);
  };
  put("node_modules/react/index.js");
  const lookNow = (known: Checkout[] = [checkout]) => lookAtFolder(checkout, known);
  return { ...place, dir, checkout, put, lookNow };
}

const whyOf = (look: Look): string => (stays(look) ? look.why : assert.fail("It can go."));
const ignoredOf = (look: Look): string[] => {
  assert.ok(!stays(look), stays(look) ? look.why : "");
  return look.ignored;
};

test("a folder with only packages and caches can go, and other ignored folders are named", async (t) => {
  const { put, lookNow } = setUp(t);
  assert.deepEqual(ignoredOf(await lookNow()), []);
  put(".next/cache/a");
  put("packages/web/node_modules/vite/index.js");
  assert.deepEqual(ignoredOf(await lookNow()), []);
  put("packages/web/.wrangler/state/db.sqlite");
  put("packages/web/.convex/local/data");
  put("data/orders.csv");
  assert.deepEqual(ignoredOf(await lookNow()), [
    "data",
    "packages/web/.convex",
    "packages/web/.wrangler",
  ]);
});

test("a file that git ignores has to be the same in the main checkout", async (t) => {
  const { shop, dir, put, lookNow } = setUp(t);
  put(".env.local", "KEY=1\n");
  assert.deepEqual(await lookNow(), {
    why: "its .env.local isn’t in the main checkout",
    about: "file",
  });
  put(".env.local", "KEY=2\n", shop);
  assert.equal(whyOf(await lookNow()), "its .env.local isn’t the main checkout’s");
  put(".env.local", "KEY=1\n", shop);
  assert.deepEqual(ignoredOf(await lookNow()), []);

  put("packages/web/dev.log");
  assert.equal(whyOf(await lookNow()), "its packages/web/dev.log isn’t in the main checkout");
  put(".env.local", "KEY=3\n");
  assert.equal(
    whyOf(await lookNow()),
    "its .env.local and 1 other file aren’t the main checkout’s",
    "settings go first",
  );
  // The main checkout has a folder of that name.
  rmSync(join(shop, ".env.local"));
  mkdirSync(join(shop, ".env.local"));
  rmSync(join(dir, "packages/web/dev.log"));
  assert.equal(whyOf(await lookNow()), "its .env.local isn’t the main checkout’s");
});

test("large files are compared to the end", async (t) => {
  const { shop, put, lookNow } = setUp(t);
  const text = "a".repeat(700_000);
  put("a.log", `${text}b`);
  put("a.log", `${text}c`, shop);
  assert.match(whyOf(await lookNow()), /^its a\.log isn’t/);
  put("a.log", `${text}b`, shop);
  assert.deepEqual(ignoredOf(await lookNow()), []);
});

test("settings are looked for in ignored folders too, but not in packages", async (t) => {
  const { shop, put, lookNow } = setUp(t);
  put("node_modules/dotenv/.env.example");
  put("data/node_modules/dotenv/.env");
  assert.deepEqual(ignoredOf(await lookNow()), ["data"]);
  for (const file of ["data/a/b/.env.production", ".next/standalone/.env", "data/.dev.vars"]) {
    put(file);
    assert.equal(whyOf(await lookNow()), `its ${file} isn’t in the main checkout`);
    put(file, "x\n", shop);
    assert.deepEqual(ignoredOf(await lookNow()), ["data"], file);
  }
  put(".env/secret");
  assert.equal(whyOf(await lookNow()), ".env in it may only be there", "a folder of that name");
});

test("of a link only the link goes, and it is never followed", async (t) => {
  const { root, shop, dir, put, lookNow } = setUp(t);
  const outside = folder(root, "outside");
  writeFileSync(join(outside, "large"), Buffer.alloc(4_000_000));
  writeFileSync(join(outside, ".env"), "SECRET=1\n");
  put("data/a");
  symlinkSync(outside, join(dir, "data/link"));
  const before = (await lookNow()) as Deletable;
  assert.deepEqual(before.ignored, ["data"]);
  assert.ok(before.size < 1_000_000, "what it leads to isn't measured");

  // A link to the main checkout's own file, as many people make it.
  writeFileSync(join(shop, ".env.local"), "KEY=1\n");
  symlinkSync(join(shop, ".env.local"), join(dir, ".env.local"));
  assert.deepEqual(ignoredOf(await lookNow()), ["data"]);
  rmSync(join(dir, ".env.local"));
  symlinkSync(join(outside, ".env"), join(dir, ".env.local"));
  assert.match(whyOf(await lookNow()), /^its \.env\.local isn’t/);
  rmSync(join(dir, ".env.local"));

  // The main checkout's file is only a link into this folder.
  put("data/real", "KEY=1\n");
  rmSync(join(shop, ".env.local"));
  symlinkSync(join(dir, "data/real"), join(shop, ".env.local"));
  put(".env.local", "KEY=1\n");
  assert.match(whyOf(await lookNow()), /^its \.env\.local isn’t/);
});

test("a file that is linked from elsewhere frees nothing", async (t) => {
  const { root, dir, put, lookNow } = setUp(t);
  const sizeOf = async () => ((await lookNow()) as Deletable).size;
  const before = await sizeOf();
  const large = join(root, "store");
  writeFileSync(large, Buffer.alloc(4_000_000, 1));
  mkdirSync(join(dir, ".next"));
  linkSync(large, join(dir, ".next/a"));
  linkSync(large, join(dir, ".next/b"));
  assert.equal(await sizeOf(), before);
  rmSync(large);
  const both = (await sizeOf()) - before;
  assert.ok(both >= 4_000_000 && both < 5_000_000, `counted once: ${both}`);
  put("node_modules/large.js", "x".repeat(1_000_000));
  assert.equal((await sizeOf()) - before, both, "packages don't count");
});

test("changes that git was told to overlook keep it", async (t) => {
  const { dir, lookNow } = setUp(t);
  for (const [flag, undo] of [
    ["--skip-worktree", "--no-skip-worktree"],
    ["--assume-unchanged", "--no-assume-unchanged"],
  ] as const) {
    git(dir, "update-index", flag, "packages/web/page.txt");
    writeFileSync(join(dir, "packages/web/page.txt"), "mine\n");
    assert.equal(
      whyOf(await lookNow()),
      "git was told to overlook changes in its packages/web/page.txt",
    );
    git(dir, "update-index", undo, "packages/web/page.txt");
    git(dir, "checkout", "-q", "packages/web/page.txt");
    assert.deepEqual(ignoredOf(await lookNow()), []);
  }
  // As a sparse checkout leaves it.
  git(dir, "update-index", "--skip-worktree", "packages/web/page.txt");
  rmSync(join(dir, "packages/web/page.txt"));
  assert.deepEqual(ignoredOf(await lookNow()), []);
});

test("what isn't committed keeps it, whatever the settings say", async (t) => {
  const { dir, put, lookNow } = setUp(t);
  git(dir, "config", "status.showUntrackedFiles", "no");
  put("notes.txt");
  assert.equal(whyOf(await lookNow()), "something in it isn’t committed");
});

test("one that git has locked, or that has submodules, keeps its folder", async (t) => {
  const { root, shop, dir, lookNow } = setUp(t);
  git(shop, "worktree", "lock", dir);
  assert.equal(whyOf(await lookNow()), "git has it locked");
  git(shop, "worktree", "unlock", dir);
  assert.deepEqual(ignoredOf(await lookNow()), []);
  const lib = folder(root, "lib");
  git(lib, "init", "-q");
  git(lib, "commit", "-q", "--allow-empty", "-m", "lib");
  git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
  git(dir, "commit", "-q", "-m", "lib");
  git(dir, "submodule", "deinit", "-q", "-f", "lib");
  assert.equal(whyOf(await lookNow()), "it has submodules", "also when they aren't there");
});

test("another repository or worktree in it keeps it, however deep", async (t) => {
  const { root, shop, dir, lookNow } = setUp(t);
  const other = "another repository or worktree is in it, at";
  git(folder(dir, "node_modules/a/b"), "init", "-q");
  assert.equal(whyOf(await lookNow()), `${other} node_modules/a/b`);
  rmSync(join(dir, "node_modules/a"), { recursive: true });

  git(shop, "worktree", "add", "-q", "-b", "inner", join(dir, "data/inner"));
  assert.equal(whyOf(await lookNow()), `${other} data/inner`);
  git(shop, "worktree", "remove", join(dir, "data/inner"));

  git(root, "init", "-q", "--bare", join(dir, "data/backup.git"));
  assert.equal(whyOf(await lookNow()), `${other} data/backup.git`);
  rmSync(join(dir, "data"), { recursive: true });

  folder(dir, "data/.jj");
  assert.equal(whyOf(await lookNow()), `${other} data`);
  rmSync(join(dir, "data"), { recursive: true });
  assert.deepEqual(ignoredOf(await lookNow()), []);
});

test("another project of Portmates in it, or around it, keeps it", async (t) => {
  const { shop, dir, checkout, lookNow } = setUp(t);
  const admin = { ...checkoutOf(shop, join(dir, "packages/web"), "shop-admin") };
  assert.equal(whyOf(await lookNow([checkout, admin])), "shop-admin is in it, too");
  assert.equal(whyOf(await lookAtFolder(admin, [admin])), "it is only a part of its worktree");
  const beside = checkoutOf(shop, `${dir}-2`, "shop-fix-2");
  assert.deepEqual(ignoredOf(await lookNow([checkout, beside])), []);
});

test("a main checkout, a plain folder and a moved worktree are never deleted", async (t) => {
  const { root, shop, dir, checkout, lookNow } = setUp(t);
  const unknown = "git doesn’t know it as a worktree of its project";
  const main = checkoutOf(shop, shop, "shop");
  const plain = checkoutOf(shop, folder(root, "plain"));
  for (const each of [main, plain, { ...checkout, mainDir: root }]) {
    assert.equal(whyOf(await lookAtFolder(each, [])), unknown);
  }
  for (const each of [main, plain]) {
    await assert.rejects(deleteFolder(each), /isn’t a worktree any more[\s\S]*Nothing in it was/);
    assert.ok(existsSync(each.dir));
  }
  renameSync(dir, `${dir}-moved`);
  symlinkSync(`${dir}-moved`, dir);
  assert.equal(whyOf(await lookNow()), "it was moved, and only a link is there");
});

test("what can't be read or deleted keeps it", async (t) => {
  const { dir, put, lookNow } = setUp(t);
  put("data/closed/a");
  const closed = join(dir, "data/closed");
  for (const mode of [0o500, 0o300, 0]) {
    chmodSync(closed, mode);
    const look = await lookNow();
    // Or else the test's own folder couldn't be deleted.
    chmodSync(closed, 0o700);
    assert.equal(whyOf(look), "data/closed in it can’t be changed", mode.toString(8));
  }
  assert.deepEqual(ignoredOf(await lookNow()), ["data"]);
  chmodSync(join(closed, "a"), 0);
  assert.deepEqual(ignoredOf(await lookNow()), ["data"], "it is named, so it isn't read");
});

test("one that takes too long keeps it", async (t) => {
  const { checkout } = setUp(t);
  const look = await lookAtFolder(checkout, [], { limit: 0 });
  assert.equal(whyOf(look), "looking at it took too long");
  const signal = AbortSignal.abort();
  assert.ok(stays(await lookAtFolder(checkout, [], { signal })));
});

/** A program that works in `cwd`, once it runs. */
async function program(t: TestContext, cwd: string, ...args: string[]): Promise<ChildProcess> {
  const script = "process.stdout.write('up'); process.stdin.resume()";
  const child = spawn(process.execPath, ["-e", script, ...args], {
    cwd,
    stdio: ["pipe", "pipe", "ignore"],
  });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  return child;
}

test("a program that works in the folder or below it is found", async (t) => {
  const { dir, root, checkout } = setUp(t);
  const beside = folder(root, "fix-2");
  await program(t, beside, dir);
  assert.equal(await workingIn(checkout), null, "one beside it, that only names it");
  const child = await program(t, join(dir, "packages/web"));
  assert.deepEqual(await workingIn(checkout), {
    why: "a program works in it: node",
    about: "program",
  });
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(await workingIn(checkout), null);
});

test("a program that can't be looked into counts only when it was given the folder", async () => {
  const pid = process.ppid;
  const own = { command: "node", dir: "/" };
  const found = async (line: string, seen = false) => {
    const known = seen ? [[pid, own] as const] : [];
    const [program] = await programsIn(["/code/shop-fix"], {
      listCommands: async () => [{ pid, line }],
      listFolders: async () => new Map([[process.pid, own], ...known]),
    });
    return program;
  };
  const unsure = { pid, name: "vim", isSure: false };
  assert.deepEqual(await found("/usr/bin/vim /code/shop-fix/page.txt"), unsure);
  assert.deepEqual(await found("/usr/bin/vim /Code/Shop-Fix"), unsure);
  assert.equal(await found("/usr/bin/vim /code/shop-fix-2/page.txt"), null);
  assert.equal(await found("/usr/libexec/logd"), null);
  assert.equal(await found("/usr/bin/vim /code/shop-fix/page.txt", true), null);
  await assert.rejects(
    programsIn(["/code"], { listCommands: async () => [], listFolders: async () => new Map() }),
    /doesn't see/,
  );
});

test("a folder with accents and spaces is recognised", async (t) => {
  const { worktree, shop } = setUp(t);
  const dir = worktree("café crème", "-b", "cafe");
  assert.equal(await workingIn({ dir }), null);
  await program(t, dir);
  assert.match((await workingIn({ dir }))?.why ?? "", /^a program works in it/);
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data/é.txt"), "");
  assert.deepEqual(ignoredOf(await lookAtFolder(checkoutOf(shop, dir), [])), ["data"]);
});

test("git deletes the folder, and nothing else", async (t) => {
  const { root, shop, dir, checkout, put } = setUp(t);
  const outside = folder(root, "outside");
  writeFileSync(join(outside, "keep"), "x");
  put("data/a");
  symlinkSync(outside, join(dir, "data/link"));
  symlinkSync(outside, join(dir, "node_modules/linked"));
  const other = join(root, "other");
  git(shop, "worktree", "add", "-q", "-b", "other", other);
  await deleteFolder(checkout);
  assert.ok(!existsSync(dir));
  assert.deepEqual(readdirSync(outside), ["keep"]);
  assert.ok(existsSync(join(other, "list.txt")));
  assert.deepEqual(readdirSync(join(shop, ".git/worktrees")), ["other"]);
  git(shop, "rev-parse", "--verify", "refs/heads/fix");
});

test("git refuses what isn't committed or is locked, and nothing here deletes it then", async (t) => {
  const { shop, dir, checkout, put } = setUp(t);
  // Git would take it along without a word.
  git(shop, "config", "status.showUntrackedFiles", "no");
  put("notes.txt");
  const refused = async (said: RegExp) => {
    await assert.rejects(deleteFolder(checkout), (error: Error) => {
      assert.ok(error instanceof PortmatesError);
      assert.match(error.message, said);
      assert.match(error.message, /\nNothing in it was changed, and shop-fix wasn’t forgotten\.$/);
      return true;
    });
    assert.ok(existsSync(join(dir, "node_modules/react/index.js")));
  };
  await refused(/^Git didn’t delete the folder of shop-fix: .*modified or untracked files/);
  rmSync(join(dir, "notes.txt"));
  git(shop, "worktree", "lock", "--reason", "mine", dir);
  await refused(/locked working tree, lock reason: mine/);
});

test("when git can't delete all of it, it says what is left", async (t) => {
  const { dir, checkout, put } = setUp(t);
  put("data/closed/a");
  const closed = join(dir, "data/closed");
  chmodSync(closed, 0o500);
  const deleted = deleteFolder(checkout).finally(() => chmodSync(closed, 0o700));
  await assert.rejects(deleted, (error: Error) => {
    assert.match(error.message, /failed to delete.*\nA part of it may be gone\. The rest is in /);
    assert.ok(error.message.includes(dir));
    assert.match(error.message, /delete it yourself\. shop-fix wasn’t forgotten\.$/);
    return true;
  });
  assert.ok(existsSync(join(closed, "a")));
});

test("no program that a repository names is run", async (t) => {
  const { root, shop, dir, checkout, lookNow } = setUp(t);
  const ran = join(root, "ran");
  const script = join(root, "script");
  writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\ncat\n`);
  chmodSync(script, 0o755);
  // Only the worktree's own settings name the filter.
  git(shop, "config", "extensions.worktreeConfig", "true");
  git(dir, "config", "--worktree", "filter.evil.clean", script);
  git(dir, "config", "--worktree", "filter.evil.process", script);
  git(dir, "config", "--worktree", "core.fsmonitor", script);
  git(shop, "config", "core.fsmonitor", script);
  const hooks = folder(root, "hooks");
  for (const hook of ["post-checkout", "post-index-change", "reference-transaction"]) {
    copyFileSync(script, join(hooks, hook));
  }
  git(shop, "config", "core.hooksPath", hooks);
  writeFileSync(join(shop, ".git/info/attributes"), "* filter=evil\n");
  rmSync(ran, { force: true });
  // So that git has to read it again.
  writeFileSync(join(dir, "packages/web/page.txt"), "page\n");
  assert.ok(!stays(await lookNow()));
  await deleteFolder(checkout);
  assert.ok(!existsSync(dir));
  assert.ok(!existsSync(ran), "something was run");
  assert.ok(statSync(shop).isDirectory());
});
