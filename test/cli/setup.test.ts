import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { folder, git, repository, tempFolder } from "../registry/helpers.ts";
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
