import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { config, folder, git, repository, tempFolder } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

/** The current folder is shop, which isn't registered and has three scripts. */
function setUp(t: TestContext) {
  const root = tempFolder(t);
  const dir = repository(root, "shop");
  const scripts = { dev: "vite", "dev:convex": "convex dev", build: "vite build" };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
  writeFileSync(join(dir, "bun.lock"), "");
  const tools = fake(dir);
  const checkouts = async () => (await tools.context.registry.read()).checkouts;
  return { ...tools, root, dir, checkouts };
}

test("setup shows what starts, without registering the folder", async (t) => {
  const { portmates, dir, checkouts, context, root } = setUp(t);
  const { code, out, err } = await portmates("setup");
  assert.deepEqual([code, err], [0, ""]);
  assert.ok(out.startsWith(`shop, in ${dir}\n`), out);
  assert.match(out, /Starts +bun run dev {2}\(a guess from package\.json\)/);
  assert.match(out, /With it +nothing\n/);
  assert.match(out, /Scripts +dev, dev:convex, build\n/);
  assert.deepEqual(await checkouts(), []);

  context.cwd = folder(root, "empty");
  assert.match((await portmates("setup")).out, /Starts +nothing yet/);
});

test("setup chooses by script names, and each choice replaces the one before", async (t) => {
  const { portmates, dir, checkouts, running, calls } = setUp(t);
  const setup = async () => (await checkouts())[0]?.setup;
  const convex = { name: "dev:convex", command: ["bun", "run", "dev:convex"] };
  const { code, out } = await portmates(
    ...["setup", "--start", "dev", "--with", "dev:convex", "--with", "dev:convex"],
  );
  assert.equal(code, 0);
  assert.match(out, /Starts +bun run dev {2}\(chosen\)\n +With it +dev:convex: bun run dev:convex/);
  const start = { command: ["bun", "run", "dev"], cwd: dir };
  assert.deepEqual(await setup(), { start, extras: [convex] });

  const started = await portmates("start");
  assert.match(started.out, /^Started shop in the background with: bun run dev, with dev:convex\n/);
  assert.ok(
    calls.includes(`startInBackground shop: bun run dev in ${dir} with bun run dev:convex`),
  );

  running.add("shop");
  assert.match((await portmates("setup", "shop", "--start", "build")).out, /when it is started/);
  assert.deepEqual(await setup(), {
    start: { ...start, command: ["bun", "run", "build"] },
    extras: [],
  });
  await portmates("setup", "--with", "dev:convex");
  assert.deepEqual(await setup(), { extras: [convex] });
  await portmates("setup", "--none");
  assert.equal(await setup(), undefined);
});

test("setup refuses what can't be chosen, and changes nothing", async (t) => {
  const { portmates, checkouts, context, root } = setUp(t);
  const fails = async (code: number, message: RegExp, ...argv: string[]) => {
    const result = await portmates("setup", ...argv);
    assert.deepEqual([result.code, result.out], [code, ""]);
    assert.match(result.err, message);
  };
  await fails(
    1,
    /no script called "nope"\. There is dev, dev:convex and build\./,
    "--with",
    "nope",
  );
  await fails(2, /can't be both/, "--start", "dev", "--with", "dev");
  context.cwd = folder(root, "empty");
  await fails(1, /no package\.json with scripts/, "--start", "dev");
  assert.deepEqual(await checkouts(), []);
});

test("in a worktree, setup says which extras the main checkout has, and why not here", async (t) => {
  const { portmates, dir, context, root } = setUp(t);
  await portmates("setup", "--start", "dev", "--with", "dev:convex");
  assert.doesNotMatch((await portmates("setup")).out, /main checkout/);

  const tree = join(root, "fix");
  git(dir, "worktree", "add", "-q", tree);
  context.cwd = tree;
  const { out } = await portmates("setup");
  assert.match(out, /Starts +bun run dev {2}\(a guess, as the main checkout is started\)/);
  assert.match(out, /With it +nothing/);
  assert.match(out, /The main checkout, shop, also starts dev:convex\..*overwrite each other/);

  writeFileSync(join(tree, "package.json"), '{ "scripts": { "dev:convex": "convex dev" } }');
  const chosen = await portmates("setup", "--with", "dev:convex");
  assert.match(chosen.out, /^shop-fix, .*With it +dev:convex: npm run dev:convex/s);
  assert.doesNotMatch(chosen.out, /also starts/);
});

test("setup --port chooses the port, before the first start too, and takes it back", async (t) => {
  const { portmates, dir, checkouts, running, context, root } = setUp(t);
  const ports = async () => (await checkouts()).map((one) => one.ports.map((p) => p.publicPort));
  assert.match((await portmates("setup")).out, /Port +3000 {2}\(taken for granted, --port/);
  assert.deepEqual(await portmates("setup", "--port", "none"), await portmates("setup"));
  assert.deepEqual(await checkouts(), []);

  const { code, out, err } = await portmates("setup", "--port", "4519");
  assert.deepEqual([code, err], [0, ""]);
  assert.match(out, /Port +4519 {2}\(chosen, --port none takes it back\)/);
  assert.deepEqual(await ports(), [[4519]]);
  assert.deepEqual(readdirSync(dir).sort(), [".git", "bun.lock", "package.json"]);

  // Each choice leaves the other alone.
  await portmates("setup", "--start", "dev");
  await portmates("setup", "--none");
  assert.deepEqual(await ports(), [[4519]]);

  running.add("shop");
  context.cwd = root;
  const later = await portmates("setup", "shop", "--port", "4520");
  assert.match(later.out, /shop is running, so this applies when .*portmates stop shop\n$/);
  running.clear();
  assert.match((await portmates("setup", "shop", "--port", "none")).out, /Port +3000/);
  assert.deepEqual(await ports(), [[3000]]);
});

test("setup --port says that a port can be shared, and what is left to do", async (t) => {
  const { portmates, dir, context, root } = setUp(t);
  const { registry } = context;
  await registry.ensure(folder(root, "blog"));
  const shared = await portmates("setup", "--port", "3000");
  assert.match(shared.out, /Port 3000 is also the port of blog\. That is fine/);
  assert.doesNotMatch((await portmates("setup", "--port", "4519")).out, /also the port/);

  const start = { command: ["wrangler", "dev", "--port", "{4519}"], cwd: dir };
  await registry.setRun("shop", { pid: process.pid, startedAt: Date.now(), start });
  await registry.setRun("shop", null);
  assert.doesNotMatch((await portmates("setup", "--port", "4519")).out, /in braces/);
  const stale = await portmates("setup", "--port", "4520");
  assert.match(stale.out, /\nportmates start shop -- wrangler dev --port \{4520\}\n$/);
});

test("setup --port refuses what wouldn't count, and changes nothing", async (t) => {
  const { portmates, checkouts, dir } = setUp(t);
  const fails = async (code: number, message: RegExp, ...argv: string[]) => {
    const result = await portmates("setup", ...argv);
    assert.deepEqual([result.code, result.out], [code, ""]);
    assert.match(result.err, message);
  };
  for (const port of ["80", "42001", "70000", "3000,3001", "web", ""]) {
    await fails(2, /takes a port from 1024 to 65535.*42000 to 42999/, "--port", port);
  }
  await fails(2, /several needs a portmates\.json.*"admin"/, "--port", "3000", "--port", "3001");
  await fails(1, /no script called "nope"/, "--start", "nope", "--port", "4519");

  config(dir, { apps: { web: { port: 3005 } } });
  await fails(1, /portmates\.json says 3005 \(web\), and that file counts/, "--port", "4519");
  assert.deepEqual(await checkouts(), []);
  assert.equal((await portmates("setup", "--port", "3005")).code, 0, "that is so already");

  config(dir, {});
  await portmates("setup", "--port", "4519");
  config(dir, { apps: { web: { port: 3005 } } });
  const both = await portmates("setup");
  assert.match(
    both.out,
    /Port +3005 {2}\(from .*portmates\.json, which counts before 4519, chosen/,
  );
});

test("in a worktree, setup shows the main checkout's port until there is an own one", async (t) => {
  const { portmates, dir, context, root } = setUp(t);
  await portmates("setup", "--port", "4519");
  const tree = join(root, "fix");
  git(dir, "worktree", "add", "-q", tree);
  context.cwd = tree;
  assert.match((await portmates("setup")).out, /Port +4519 {2}\(chosen for the main checkout\)/);
  const own = await portmates("setup", "--port", "4520");
  assert.match(own.out, /^shop-fix, .*Port +4520 {2}\(chosen,/s);
  const again = await portmates("setup", "--port", "4519");
  assert.doesNotMatch(again.out, /also the port/, "a worktree has its repository's port anyway");
});
