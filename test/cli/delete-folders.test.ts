import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { DashboardOptions } from "../../src/dashboard.ts";
import { registryFile } from "../../src/paths.ts";
import { type Checkout, PortmatesError, type RegistryState } from "../../src/types.ts";
import { commit, repositories } from "../finished/helpers.ts";
import { folder, git } from "../registry/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

const DAY = 24 * 3600_000;
const ARGS = ["forget", "--finished", "--delete-folders"];

/** shop, with a finished worktree for each name, and packages in it. */
async function setUp(t: TestContext, ...names: string[]) {
  const place = repositories(t);
  const { root, shop, worktree } = place;
  commit(shop, ".gitignore", "node_modules\n.env*\n.convex/\n.wrangler/\n");
  git(shop, "push", "-q");
  const tools = fake(root, proxyOn3000);
  const { registry } = tools.context;
  await registry.ensure(shop);
  const dir = (name: string) => join(root, name);
  const put = (name: string, path: string, text: string | Buffer = "x\n") => {
    const file = join(root, name, path);
    folder(join(file, ".."));
    writeFileSync(file, text);
  };
  for (const name of names) {
    worktree(name);
    put(name, "node_modules/react/index.js", Buffer.alloc(3 * 1024 * 1024, 1));
    await registry.ensure(dir(name));
  }
  const state = JSON.parse(readFileSync(registryFile(), "utf8")) as RegistryState;
  for (const checkout of state.checkouts) checkout.registeredAt = Date.now() - 5 * DAY;
  writeFileSync(registryFile(), JSON.stringify(state));
  const left = async () => (await registry.read()).checkouts.map(({ name }) => name);
  const there = () => names.filter((name) => existsSync(dir(name)));
  return { ...place, ...tools, dir, put, left, there };
}

const hasBranch = (shop: string, name: string) =>
  execFileSync("git", ["branch", "--list", name], { cwd: shop, encoding: "utf8" }).includes(name);

test("--delete-folders names each folder and what goes with it, asks once, and deletes", async (t) => {
  const { portmates, context, put, left, there, shop } = await setUp(t, "a", "gift-cards", "own");
  put("a", "packages/web/.convex/data");
  put("a", "packages/web/.wrangler/state");
  put("own", ".env.local");
  let questions = 0;
  context.confirm = async (question) => {
    questions += 1;
    assert.equal(question, "Forget 3 worktrees and delete 2 folders?");
    return false;
  };
  const explained = `These worktrees are finished, and their folders can go:
  shop-a             3 MB      .convex, .wrangler
  shop-gift-cards    3 MB

This one is only forgotten, and keeps its folder:
  shop-own: its .env.local isn’t in the main checkout

On the right is what git doesn’t keep, such as local test data. It goes for good, with the
packages. Their branches stay, and everything on them.
Portmates also deletes the sign-ins and the output that it kept of them.

`;
  assert.deepEqual(await portmates(...ARGS), {
    code: 1,
    out: `${explained}Nothing was changed.\n`,
    err: "",
  });
  assert.deepEqual(there(), ["a", "gift-cards", "own"]);
  assert.equal((await left()).length, 4);

  context.confirm = async () => true;
  const { code, out } = await portmates(...ARGS);
  assert.equal(code, 0);
  assert.equal(
    out,
    `${explained}\nForgot 3 worktrees and deleted 2 of their folders. That freed 6 MB.\n`,
  );
  assert.equal(questions, 1);
  assert.deepEqual(there(), ["own"]);
  assert.deepEqual(await left(), ["shop"]);
  for (const name of ["a", "gift-cards", "own"]) assert.ok(hasBranch(shop, name), name);
  assert.ok(existsSync(join(shop, "list.txt")));
});

test("--yes skips the question, and then the result has the reasons", async (t) => {
  const { portmates, put, left, there } = await setUp(t, "a", "own");
  put("own", ".env.local");
  assert.deepEqual(await portmates(...ARGS, "--yes"), {
    code: 0,
    out:
      "Forgot 2 worktrees and deleted 1 of their folders. That freed 3 MB.\n" +
      "The folder of shop-own is still there, because its .env.local isn’t in the main checkout.\n",
    err: "",
  });
  assert.deepEqual([there(), await left()], [["own"], ["shop"]]);
  assert.match((await portmates(...ARGS)).err, /has to be confirmed/);
});

test("one worktree has a question of its own, and none has none", async (t) => {
  const { portmates, context, put } = await setUp(t, "a");
  const questions: string[] = [];
  context.confirm = async (question) => {
    questions.push(question);
    return questions.length > 1;
  };
  put("a", ".env.local");
  const kept = await portmates(...ARGS);
  assert.match(
    kept.out,
    /^This one is only forgotten, and keeps its folder:\n {2}shop-a: its \.env/,
  );
  assert.doesNotMatch(kept.out, /goes? for good/);
  put("shop", ".env.local");
  const { out } = await portmates(...ARGS);
  assert.match(out, /^This worktree is finished, and its folder can go:\n {2}shop-a {4}3 MB\n\n/);
  assert.match(out, /What is in it goes for good\. Its branch stays/);
  assert.match(out, /\nForgot 1 worktree and deleted its folder\. That freed 3 MB\.\n$/);
  assert.deepEqual(questions, ["Forget shop-a?", "Forget shop-a and delete its folder?"]);
  assert.match((await portmates(...ARGS)).out, /^No worktree is finished/);
});

test("--delete-folders is refused without --finished, and without a terminal", async (t) => {
  const { portmates, there } = await setUp(t, "a");
  for (const args of [["--delete-folders"], ["shop-a"], ["--gone"], ["--finished", "shop-a"]]) {
    const { code, err } = await portmates("forget", ...args, "--delete-folders", "--yes");
    assert.ok(code !== 0);
    assert.match(err, /--delete-folders only goes with --finished/);
  }
  const { code, err } = await portmates(...ARGS);
  assert.equal(code, 1);
  assert.match(err, /has to be confirmed.*add --yes/);
  assert.deepEqual(there(), ["a"]);
});

test("everything is looked at again after the question", async (t) => {
  const names = ["changed", "started", "used", "own", "data", "locked", "window", "stays", "fine"];
  const { portmates, context, running, put, left, there, shop, dir } = await setUp(t, ...names);
  put("stays", ".env.local");
  put("data", ".convex/a");
  context.isWindowOpen = async (name) => name === "shop-window";
  context.confirm = async () => {
    put("changed", "notes.txt");
    running.add("shop-started");
    const child = spawn("/bin/cat", { cwd: dir("used"), stdio: ["pipe", "pipe", "ignore"] });
    t.after(() => child.kill("SIGKILL"));
    child.stdin.write("up");
    await once(child.stdout, "data");
    put("own", "packages/web/.env.local");
    put("data", ".wrangler/a");
    git(shop, "worktree", "lock", dir("locked"));
    // The question said that this one stays, so it does.
    rmSync(join(dir("stays"), ".env.local"));
    return true;
  };
  const { code, out, err } = await portmates(...ARGS);
  assert.equal(code, 1);
  assert.equal(
    out.slice(out.indexOf("\nForgot") + 1),
    `Forgot 6 worktrees and deleted 1 of their folders. That freed 3 MB.
The folder of shop-used is still there, because a program works in it: cat.
The folder of shop-own is still there, because its packages/web/.env.local isn’t in the main checkout.
The folder of shop-data is still there, because it has .wrangler now, which wasn’t there before.
The folder of shop-locked is still there, because git has it locked.
shop-changed was kept, because it changed, and isn't finished any more.
shop-started was kept, because it was started just now.
`,
  );
  assert.match(err, /^shop-window's window is still open, so nothing of it was deleted\./);
  assert.deepEqual(there(), names.slice(0, -1));
  assert.deepEqual(await left(), ["shop", "shop-changed", "shop-started", "shop-window"]);
});

test("one that restarts right then keeps its folder, although nothing runs", async (t) => {
  const { portmates, context, there, left, dir } = await setUp(t, "a");
  const { registry } = context;
  context.confirm = async () => {
    const start = { command: ["vite"], cwd: dir("a") };
    const at = Date.now();
    await registry.setRestart("shop-a", () => ({
      ...{ id: "r1", pid: process.pid, at, start, background: true },
    }));
    return true;
  };
  const { out } = await portmates(...ARGS);
  assert.match(out, /shop-a was kept, because it was started just now\./);
  assert.deepEqual(there(), ["a"]);
  assert.deepEqual(await left(), ["shop", "shop-a"]);
});

test("when git fails, the record stays and the others go on", async (t) => {
  const { portmates, root, shop, left, there } = await setUp(t, "a", "b");
  const real = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
  const script = join(folder(root, "bin"), "git");
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$*" in *"remove ${join(root, "a")}") echo "fatal: no way" >&2; exit 128;; esac\n` +
      `exec '${real}' "$@"\n`,
  );
  chmodSync(script, 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${join(root, "bin")}:${before}`;
  t.after(() => {
    process.env.PATH = before;
  });
  assert.deepEqual(await portmates(...ARGS, "--yes"), {
    code: 1,
    out: "Forgot 1 worktree and deleted its folder. That freed 3 MB.\n",
    err:
      "Git didn’t delete the folder of shop-a: no way\n" +
      "Nothing in it was changed, and shop-a wasn’t forgotten.\n",
  });
  assert.deepEqual([there(), await left()], [["a"], ["shop", "shop-a"]]);
  assert.ok(existsSync(shop));
});

test("forget --finished alone still leaves every folder", async (t) => {
  const { portmates, left, there } = await setUp(t, "a", "b");
  assert.equal((await portmates("forget", "--finished", "--yes")).code, 0);
  assert.deepEqual([there(), await left()], [["a", "b"], ["shop"]]);
});

test("the dashboard looks at the folders, and says how deleting went", async (t) => {
  const { portmates, context, put, left, there, root, dir } = await setUp(t, "a", "own", "c");
  await context.registry.ensure(folder(root, "lost"));
  rmSync(join(root, "lost"), { recursive: true });
  put("a", "packages/web/.convex/data");
  put("own", ".env.local");
  Object.assign(context, { terminal: { input: process.stdin, output: process.stdout } });
  const use = async (act: (options: DashboardOptions) => Promise<void>) => {
    context.runDashboard = async (options) => {
      await act(options);
      return 0;
    };
    assert.equal((await portmates()).code, 0);
  };
  const { checkouts } = await context.registry.read();
  const finished = checkouts.filter(({ name }) => /-(a|own|c)$/.test(name));
  const gone = checkouts.filter(({ name }) => name === "lost");
  const signal = new AbortController().signal;
  const clear = (
    of: Checkout[],
    looks: Awaited<ReturnType<DashboardOptions["lookAtFolders"]>>,
  ) => ({
    kind: "clear" as const,
    checkouts: [...of, ...gone],
    finished: of,
    looks,
    deleting: true as const,
  });
  await use(async ({ lookAtFolders, clearWithFolders }) => {
    const looks = await lookAtFolders(finished, signal);
    assert.deepEqual(
      looks.map((look) => ("why" in look ? look.about : look.ignored)),
      [["packages/web/.convex"], "file", []],
    );
    put("c", "notes.txt");
    await assert.rejects(clearWithFolders(clear(finished, looks)), (error: Error) => {
      assert.ok(error instanceof PortmatesError);
      assert.equal(
        error.message,
        "Forgot 2 worktrees and deleted 1 of their folders. That freed 3 MB.\n" +
          "The folder of own is still there.\n" +
          "Forgot 1 project whose folder was gone.\n" +
          "shop-c was kept, because it changed, and isn't finished any more.",
      );
      return true;
    });
    assert.deepEqual(
      [there(), await left()],
      [
        ["own", "c"],
        ["shop", "shop-c"],
      ],
    );
  });
  rmSync(join(dir("c"), "notes.txt"));
  await use(async ({ lookAtFolders, clearWithFolders }) => {
    const one = finished.slice(2);
    const action = { ...clear(one, await lookAtFolders(one, signal)), checkouts: one };
    assert.deepEqual(await clearWithFolders(action), [
      "Forgot 1 worktree and deleted its folder. That freed 3 MB.",
    ]);
  });
  assert.deepEqual(there(), ["own"]);
});

test("a link in place of the packages is no reason to keep a folder", async (t) => {
  const { portmates, dir, shop, there } = await setUp(t, "a");
  mkdirSync(join(shop, "node_modules/react"), { recursive: true });
  rmSync(join(dir("a"), "node_modules"), { recursive: true });
  symlinkSync(join(shop, "node_modules"), join(dir("a"), "node_modules"));
  assert.equal((await portmates(...ARGS, "--yes")).code, 0);
  assert.deepEqual(there(), []);
  assert.ok(existsSync(join(shop, "node_modules/react")));
});
