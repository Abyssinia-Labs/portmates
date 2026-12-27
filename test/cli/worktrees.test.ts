import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Context } from "../../src/commands/context.ts";
import { type DashboardOptions, InstallFirst } from "../../src/dashboard.ts";
import { findStart, lookForStart } from "../../src/status.ts";
import { type Checkout, PortmatesError } from "../../src/types.ts";
import { folder, git, repository, tempFolder } from "../registry/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

const SCRIPTS = { dev: "convex dev && vite", "dev:local": "node local.mjs", convex: "convex dev" };

/** shop, which uses Bun, and its worktree shop-fix, which uses pnpm. Both have the same scripts. */
async function setUp(t: TestContext) {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  const write = (dir: string, scripts: object) =>
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
  write(main, SCRIPTS);
  write(tree, SCRIPTS);
  writeFileSync(join(main, "bun.lock"), "");
  writeFileSync(join(tree, "pnpm-lock.yaml"), "");
  const tools = fake(main, proxyOn3000);
  const { registry } = tools.context;
  await registry.ensure(main);
  await registry.ensure(tree);
  const checkouts = async () => (await registry.read()).checkouts;
  const find = async (name: string) =>
    (await checkouts()).find((checkout) => checkout.name === name) as Checkout;
  /** Has it run this and be stopped, in a way that `resume` starts it again. */
  const ran = async (name: string, ...command: string[]) => {
    const { dir } = await find(name);
    const start = { command, cwd: dir };
    const run = { pid: process.pid, startedAt: Date.now(), background: true, start };
    await registry.setRun(name, run);
    await registry.noteStop(name, process.pid, "all");
    await registry.setRun(name, null);
  };
  const listed = async (name: string) => {
    const { projects } = JSON.parse((await tools.portmates("list", "--json")).out);
    return projects.find((project: { name: string }) => project.name === name);
  };
  const starts = () => tools.calls.splice(0).filter((call) => call.startsWith("startIn"));
  return { ...tools, registry, root, main, tree, write, find, checkouts, ran, listed, starts };
}

const LOCAL = "pnpm run dev:local";

test("a worktree starts with the first there is: its own choice, the one for all, its last", async (t) => {
  const { portmates, find, checkouts, ran, tree, main } = await setUp(t);
  const how = async () => {
    const start = await findStart(await find("shop-fix"), await checkouts());
    return start && [start.from, start.command.join(" "), start.guessed, start.cwd];
  };
  assert.deepEqual(await how(), ["package", "pnpm run dev", true, tree]);
  await ran("shop", "bun", "run", "dev");
  assert.deepEqual(await how(), ["main", "bun run dev", true, tree]);
  await ran("shop-fix", "make");
  assert.deepEqual(await how(), ["last", "make", false, tree]);
  // By name, and with the worktree's own package manager.
  await portmates("setup", "shop", "--worktrees", "dev:local");
  assert.deepEqual(await how(), ["worktrees", LOCAL, false, tree]);
  await portmates("setup", "shop-fix", "--start", "convex");
  assert.deepEqual(await how(), ["setup", "pnpm run convex", false, tree]);
  assert.equal(
    (await lookForStart(await find("shop-fix"), await checkouts())).worktreeChoice,
    undefined,
  );
  await portmates("setup", "shop-fix", "--none");
  assert.deepEqual(await how(), ["worktrees", LOCAL, false, tree]);
  await portmates("setup", "shop", "--worktrees", "none");
  assert.deepEqual(await how(), ["last", "make", false, tree]);

  await portmates("setup", "shop", "--worktrees", "dev:local");
  const own = await findStart(await find("shop"), await checkouts());
  assert.deepEqual([own?.from, own?.cwd], ["last", main], "the main checkout itself is as before");
});

test("setup --worktrees shows, changes and takes back only that choice", async (t) => {
  const { portmates, find, running } = await setUp(t);
  const of = async () => {
    const { setup, chosenPort, worktreeScript } = await find("shop");
    return [setup?.start?.command.at(-1), setup?.extras.length, chosenPort, worktreeScript];
  };
  const before = await portmates("setup");
  assert.match(before.out, /\n {2}Worktrees {2}start as it does {2}\(--worktrees <script> /);
  await portmates("setup", "--start", "dev", "--with", "convex", "--port", "4519");
  const chosen = await portmates("setup", "--worktrees", "dev:local");
  assert.deepEqual([chosen.code, chosen.err], [0, ""]);
  assert.match(
    chosen.out,
    /\n {2}Worktrees {2}start with dev:local {2}\(chosen, --worktrees none takes it back\)\n/,
  );
  assert.deepEqual(await of(), ["dev", 1, 4519, "dev:local"]);
  await portmates("setup", "--start", "convex");
  assert.deepEqual(await of(), ["convex", 0, 4519, "dev:local"]);
  const none = await portmates("setup", "--none");
  assert.match(none.out, /start with dev:local/, "it says that this one stays");
  await portmates("setup", "--port", "none");
  assert.deepEqual(await of(), [undefined, undefined, undefined, "dev:local"]);

  running.add("shop");
  assert.doesNotMatch((await portmates("setup", "--worktrees", "dev")).out, /runs? now|running/);
  running.add("shop-fix");
  const later = await portmates("setup", "--worktrees", "dev:local");
  assert.match(later.out, /\nshop-fix runs now, so this applies there at the next start\.\n$/);
  await portmates("setup", "--worktrees", "none");
  assert.deepEqual(await of(), [undefined, undefined, undefined, undefined]);
});

test("setup --install-in-worktrees is one choice of its own for a main checkout", async (t) => {
  const { portmates, find, running, listed, context, root, registry } = await setUp(t);
  const command = "bun install --frozen-lockfile";
  const before = await portmates("setup");
  assert.match(before.out, /\n {2}Packages {3}not installed in worktrees {2}\(--install-in/);
  assert.equal((await listed("shop")).installInWorktrees, false);
  const on = await portmates("setup", "shop", "--install-in-worktrees", "on");
  assert.deepEqual(on, {
    code: 0,
    out: `The worktrees of shop install their packages when they start: ${command}\n`,
    err: "",
  });
  assert.equal((await find("shop")).installInWorktrees, true);
  assert.equal((await listed("shop")).installInWorktrees, true);
  assert.equal((await listed("shop-fix")).installInWorktrees, false, "it is the main one's");
  for (const others of [["--start", "dev"], ["--none"], ["--worktrees", "dev"]]) {
    const { out } = await portmates("setup", ...others);
    assert.match(out, /\n {2}Packages {3}installed when a worktree starts: bun install --frozen/);
  }
  running.add("shop-fix");
  const again = await portmates("setup", "--install-in-worktrees", "on");
  assert.match(again.out, /\nshop-fix runs now, so this applies there at the next start\.\n$/);
  const off = await portmates("setup", "--install-in-worktrees", "off");
  assert.match(off.out, /^The worktrees of shop don't install their packages by themselves\./);
  assert.equal("installInWorktrees" in (await find("shop")), false);

  const checkouts = JSON.stringify((await registry.read()).checkouts);
  const fails = async (code: number, message: RegExp, ...argv: string[]) => {
    const result = await portmates("setup", ...argv);
    assert.deepEqual([result.code, result.out], [code, ""]);
    assert.match(result.err, message);
    assert.equal(JSON.stringify((await registry.read()).checkouts), checkouts);
  };
  await fails(2, /takes on or off/, "--install-in-worktrees", "yes");
  for (const which of ["on", "off"]) {
    await fails(
      1,
      new RegExp(
        `shop-fix is a worktree\\..*: portmates setup shop --install-in-worktrees ${which}\\n$`,
      ),
      ...["shop-fix", "--install-in-worktrees", which],
    );
  }
  context.cwd = folder(root, "plain");
  await fails(
    1,
    /isn't in a git repository, so it has no worktrees/,
    "--install-in-worktrees",
    "on",
  );
  await registry.remove("shop");
  context.cwd = join(root, "fix");
  const unknown = await portmates("setup", "--install-in-worktrees", "on");
  assert.match(unknown.err, /: cd .*shop.* && portmates setup --install-in-worktrees on\n$/);
});

test("the dashboard's answer installs once, or always for that project's worktrees", async (t) => {
  const { portmates, context, find, main, tree, starts } = await setUp(t);
  for (const dir of [main, tree]) {
    const needs = { scripts: SCRIPTS, dependencies: { vite: "7" } };
    writeFileSync(join(dir, "package.json"), JSON.stringify(needs));
  }
  context.terminal = {} as NonNullable<Context["terminal"]>;
  const start = { command: ["vite"], cwd: tree };
  const first = `startInBackground shop-fix: vite in ${tree}, installing first`;
  context.runDashboard = async ({ startProject, readInstall }) => {
    const fix = await find("shop-fix");
    assert.deepEqual(await readInstall(await find("shop")), [
      "bun",
      "install",
      "--frozen-lockfile",
    ]);
    await assert.rejects(startProject(fix, start), InstallFirst);
    assert.deepEqual(starts(), []);
    await startProject(fix, start, "once");
    assert.deepEqual(starts(), [first]);
    assert.equal((await find("shop")).installInWorktrees, undefined);
    await startProject(fix, start, "always");
    assert.deepEqual(starts(), [first]);
    assert.equal((await find("shop")).installInWorktrees, true);
    await startProject(fix, start);
    assert.deepEqual(starts(), [first.replace(", installing first", "")], "the run decides that");
    return 0;
  };
  assert.deepEqual(await portmates(), { code: 0, out: "", err: "" });
});

test("setup --worktrees refuses what can't be chosen, and changes nothing", async (t) => {
  const { portmates, checkouts, context, root, tree, main, write, registry } = await setUp(t);
  const before = await checkouts();
  const fails = async (code: number, message: RegExp, ...argv: string[]) => {
    const result = await portmates("setup", ...argv);
    assert.deepEqual([result.code, result.out], [code, ""]);
    assert.match(result.err, message);
    assert.deepEqual(await checkouts(), before);
  };
  await fails(1, /no script called "nope"\. There is dev, dev:local/, "--worktrees", "nope");
  await fails(1, /no script called "nope"/, "--start", "dev", "--worktrees", "nope");
  await fails(2, /takes one script/, "--worktrees", "dev", "--worktrees", "dev:local");
  for (const script of ["dev:local", "none"]) {
    await fails(
      1,
      new RegExp(
        `shop-fix is a worktree\\..*: portmates setup shop --worktrees ${script}\\n` +
          ".*alone: portmates setup shop-fix --start <script>",
      ),
      ...["shop-fix", "--worktrees", script],
    );
  }
  context.cwd = folder(root, "plain");
  write(context.cwd, SCRIPTS);
  await fails(1, /isn't in a git repository, so it has no worktrees/, "--worktrees", "dev");

  await registry.remove("shop");
  context.cwd = tree;
  const { err } = await portmates("setup", "--worktrees", "dev:local");
  assert.ok(err.includes(`: cd ${main} && portmates setup --worktrees dev:local\n`), err);
});

test("start in a worktree uses the choice without asking, and says what it replaced", async (t) => {
  const { portmates, context, starts, ran, tree } = await setUp(t);
  await portmates("setup", "--with", "convex", "--worktrees", "dev:local");
  context.cwd = tree;
  const first = await portmates("start");
  assert.deepEqual([first.code, first.err], [0, ""]);
  assert.match(first.out, /^Started shop-fix in the background with: pnpm run dev:local\n/);
  assert.doesNotMatch(first.out, /guess|counts before/);
  assert.deepEqual(starts(), [`startInBackground shop-fix: ${LOCAL} in ${tree}`], "no extras");

  const given = await portmates("start", "--", "bun", "run", "dev");
  assert.deepEqual(starts(), [`startInBackground shop-fix: bun run dev in ${tree}`]);
  assert.match(given.out, /start shop-fix` still uses the one chosen .*: pnpm run dev:local\n$/);
  await ran("shop-fix", "bun", "run", "dev");
  const next = await portmates("start");
  assert.deepEqual(starts(), [`startInBackground shop-fix: ${LOCAL} in ${tree}`]);
  assert.match(next.out, /shop-fix was started last with: bun run dev\n.*counts before that\.\n$/);
  assert.match((await portmates("setup")).out, /dev:local {2}\(chosen for the worktrees of shop\)/);
});

const MISSING =
  /^shop-fix can't be started: the worktrees of shop start with dev:local, and this one has no script .*isn't started with anything else.*\n.*portmates setup shop-fix --start <script>\n.*portmates start shop-fix -- <command>/;

test("start does nothing without the chosen script, unless it gets a command", async (t) => {
  const { portmates, context, calls, starts, ran, tree, write, checkouts, registry } =
    await setUp(t);
  await portmates("setup", "--worktrees", "dev:local");
  write(tree, { dev: "vite" });
  await ran("shop-fix", "pnpm", "run", "dev");
  context.cwd = tree;
  for (const argv of [["start"], ["start", "shop-fix", "--wait"]]) {
    const { code, out, err } = await portmates(...argv);
    assert.deepEqual([code, out], [1, ""]);
    assert.match(err, MISSING);
  }
  assert.deepEqual(calls, []);
  const shown = await portmates("setup");
  assert.match(shown.out, /Starts +nothing: the worktrees of shop start with dev:local, and this/);

  const given = await portmates("start", "--", "pnpm", "run", "dev");
  assert.equal(given.code, 0);
  assert.deepEqual(starts(), [`startInBackground shop-fix: pnpm run dev in ${tree}`]);
  assert.match(given.out, /still starts nothing: .*portmates setup shop-fix --start <script>\n$/);

  // One that isn't registered yet has no name to give, and stays that way.
  await registry.remove("shop-fix");
  const unknown = await portmates("start");
  assert.match(unknown.err, /^This worktree can't be started.*\n.*portmates setup --start /);
  assert.equal((await checkouts()).length, 1);

  await portmates("setup", "--start", "dev");
  assert.equal((await portmates("start")).code, 0);
  assert.deepEqual(starts(), [`startInBackground shop-fix: pnpm run dev in ${tree}`]);
});

test("resume uses the choice, and starts nothing where the script is missing", async (t) => {
  const { portmates, ran, starts, write, tree, main } = await setUp(t);
  await ran("shop", "bun", "run", "dev");
  await ran("shop-fix", "pnpm", "run", "dev");
  await portmates("setup", "--worktrees", "dev:local");
  const { code, out } = await portmates("resume");
  assert.equal(code, 0);
  assert.match(out, /Started shop-fix .* with: pnpm run dev:local\n/);
  assert.match(out, /shop-fix was started last with: pnpm run dev\n/);
  const shop = `startInBackground shop: bun run dev in ${main}`;
  assert.deepEqual(starts().sort(), [`startInBackground shop-fix: ${LOCAL} in ${tree}`, shop]);

  write(tree, { dev: "vite" });
  const missing = await portmates("resume");
  assert.equal(missing.code, 1);
  assert.match(missing.err, MISSING);
  assert.deepEqual(starts(), [shop]);

  // A choice for this very worktree says nothing about what ran.
  await portmates("setup", "shop-fix", "--start", "dev");
  assert.equal((await portmates("resume")).code, 0);
  assert.equal(starts().length, 2);
});

test("at login the choice counts too, and a missing script is said in the output", async (t) => {
  const { portmates, calls, starts, write, tree, ran, find } = await setUp(t);
  assert.match((await portmates("autostart", "on", "shop-fix")).err, /would be a guess/);
  await ran("shop-fix", "pnpm", "run", "dev");
  await portmates("setup", "--worktrees", "dev:local");
  assert.match((await portmates("autostart", "on", "shop-fix")).out, /with: pnpm run dev:local\n/);
  const login = await portmates("autostart", "run");
  assert.equal(login.code, 0);
  assert.match(login.out, /shop-fix was started last with: pnpm run dev\n/);
  assert.deepEqual(starts(), [`startInBackground shop-fix: ${LOCAL} in ${tree}`]);

  write(tree, { dev: "vite" });
  const missing = await portmates("autostart", "run");
  assert.equal(missing.code, 1);
  assert.match(missing.err, MISSING);
  const said = calls.filter((call) => call.startsWith("replaceOutput"));
  assert.match(
    said.join(),
    /^replaceOutput shop-fix: It was not started at login\. shop-fix can't/,
  );
  assert.deepEqual(starts(), []);
  assert.deepEqual((await find("shop-fix")).lastRun?.command, ["pnpm", "run", "dev"]);
  assert.match((await portmates("autostart", "on", "shop-fix")).err, MISSING);
});

test("list --json says where the command comes from, and which script is missing", async (t) => {
  const { portmates, listed, write, tree, running } = await setUp(t);
  const fix = async () => {
    const { start, missingScript, worktreeScript } = await listed("shop-fix");
    return { start, missingScript, worktreeScript };
  };
  const start = { command: "pnpm run dev", guessed: true, extras: [], from: "package" };
  assert.deepEqual(await fix(), { start, missingScript: null, worktreeScript: null });
  assert.equal((await listed("shop")).worktreeScript, null);
  await portmates("setup", "--worktrees", "dev:local");
  assert.equal((await listed("shop")).worktreeScript, "dev:local");
  assert.deepEqual(await fix(), {
    start: { command: LOCAL, guessed: false, extras: [], from: "worktrees" },
    missingScript: null,
    worktreeScript: null,
  });
  write(tree, { dev: "vite" });
  const missing = { start: null, missingScript: "dev:local", worktreeScript: null };
  assert.deepEqual(await fix(), missing);
  running.add("shop-fix");
  assert.deepEqual(await fix(), missing, "while it runs too, for its next start");
});

test("a project in a folder of the repository has its own choice for the worktrees", async (t) => {
  const { context, portmates, main, tree, write } = await setUp(t);
  for (const top of [main, tree]) {
    mkdirSync(join(top, "web"));
    writeFileSync(join(top, "web", "portmates.json"), '{ "name": "web" }');
    write(join(top, "web"), { dev: "vite", safe: "vite --local" });
  }
  context.cwd = join(main, "web");
  await portmates("setup", "--worktrees", "safe");
  context.cwd = join(tree, "web");
  assert.match((await portmates("start")).out, /^Started web-fix .* with: npm run safe\n/);
  context.cwd = tree;
  assert.match((await portmates("start")).out, /with: pnpm run dev\n/, "the other one has none");
});

test("the dashboard saves the choice, and starts and resumes by it", async (t) => {
  const { context, portmates, find, checkouts, ran, starts, write, tree, main } = await setUp(t);
  context.terminal = { input: process.stdin, output: process.stdout } as unknown as NonNullable<
    Context["terminal"]
  >;
  const inDashboard = async (use: (options: DashboardOptions) => Promise<void>) => {
    context.runDashboard = async (options) => {
      await use(options);
      return 0;
    };
    assert.deepEqual(await portmates(), { code: 0, out: "", err: "" });
  };
  const refusal = (message: RegExp) => (error: Error) =>
    error instanceof PortmatesError && message.test(error.message);
  await ran("shop-fix", "pnpm", "run", "dev");
  await inDashboard(async ({ readStatus, readScripts, saveSetup, resume }) => {
    const status = async (name: string) =>
      (await readStatus()).projects.find(({ checkout }) => checkout.name === name);
    assert.equal((await status("shop"))?.isMain, true);
    assert.equal((await status("shop-fix"))?.isMain, undefined);
    const shop = await find("shop");
    const scripts = await readScripts(shop);
    const choice = { start: "dev", extras: [], scripts };
    await saveSetup(shop, { ...choice, worktrees: "dev:local" });
    assert.equal((await find("shop")).worktreeScript, "dev:local");
    assert.deepEqual((await find("shop")).setup?.start?.command, ["bun", "run", "dev"]);
    await assert.rejects(
      saveSetup(shop, { ...choice, worktrees: null }),
      refusal(/shop changed in the meantime, so nothing was saved/),
    );
    const { start, worktreeChoice } = (await status("shop-fix")) ?? {};
    assert.deepEqual([start?.command.join(" "), start?.from], [LOCAL, "worktrees"]);
    assert.deepEqual(worktreeChoice, { script: "dev:local", main: "shop" });

    await resume([await find("shop-fix")]);
    assert.deepEqual(starts(), [`startInBackground shop-fix: ${LOCAL} in ${tree}`]);
    write(tree, { dev: "vite" });
    const now = await status("shop-fix");
    assert.deepEqual([now?.start, now?.worktreeChoice?.isMissing], [undefined, true]);
    await assert.rejects(resume([await find("shop-fix")]), refusal(MISSING));
    assert.deepEqual(starts(), []);

    // One that has gone from the main checkout since stays, unless somebody takes it back.
    write(main, { dev: "vite", convex: "convex dev" });
    const left = await readScripts(shop);
    const same = { start: "convex", extras: [], scripts: left };
    await saveSetup(await find("shop"), { ...same, worktrees: "dev:local" });
    assert.equal((await find("shop")).worktreeScript, "dev:local");
    await assert.rejects(
      saveSetup(await find("shop"), { ...same, scripts, worktrees: "dev" }),
      refusal(/scripts of shop changed/),
    );
    await saveSetup(await find("shop"), { ...same, worktrees: null });
    assert.equal((await find("shop")).worktreeScript, undefined);
  });
  rmSync(tree, { recursive: true });
  assert.equal(await findStart(await find("shop-fix"), await checkouts()), null);
});
