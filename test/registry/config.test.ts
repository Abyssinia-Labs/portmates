import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { findGit, findProject, numbered, readBranch, toLabel } from "../../src/config.ts";
import { PortmatesError } from "../../src/types.ts";
import { config, folder, git, repository, tempFolder } from "./helpers.ts";

test("labels are valid DNS labels", () => {
  assert.equal(toLabel("Bakery App"), "bakery-app");
  assert.equal(toLabel("--Émile_v2.0--"), "emile-v2-0");
  assert.equal(toLabel("проект"), "");
  assert.equal(toLabel(`${"a".repeat(62)}-b`), "a".repeat(62));
  assert.equal(numbered("a".repeat(63), 12), `${"a".repeat(60)}-12`);
});

test("a plain folder is its own checkout, named after itself", async (t) => {
  const dir = folder(tempFolder(t), "My Shop");
  assert.deepEqual(await findProject(dir), {
    dir,
    name: "my-shop",
    apps: [{ app: "web", publicPort: 3000 }],
    marked: false,
  });
});

test("symlinks are resolved, and a missing folder is explained", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  symlinkSync(dir, join(root, "link"));
  assert.equal((await findProject(join(root, "link"))).dir, dir);
  await assert.rejects(findProject(join(root, "nope")), /There is no folder at .*nope/);
});

test("a repository is found from any folder inside it", async (t) => {
  const dir = repository(tempFolder(t), "bakery");
  const project = await findProject(folder(dir, "apps", "web"));
  assert.deepEqual([project.dir, project.name, project.marked], [dir, "bakery", true]);
});

test("a linked worktree is its own checkout, named after both", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "bakery");
  const inside = join(main, ".worktrees", "Fix UI");
  git(main, "worktree", "add", "-q", "-b", "fix-ui", inside);
  git(main, "worktree", "add", "-q", join(root, "elsewhere"));

  const first = await findProject(folder(inside, "src"));
  assert.deepEqual([first.dir, first.name], [inside, "bakery-fix-ui"]);
  assert.equal((await findProject(join(root, "elsewhere"))).name, "bakery-elsewhere");
  assert.equal((await findProject(main)).name, "bakery");
});

test("a worktree in a folder named after the repository is named after the one above", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "Gallery");
  const named = async (...parts: string[]) => {
    const tree = join(root, ...parts);
    git(main, "worktree", "add", "-q", "--detach", tree);
    return (await findProject(tree)).name;
  };
  assert.equal(await named("bug-123", "gallery"), "gallery-bug-123");
  assert.equal(await named("bug-124", "gallery", "gallery"), "gallery-bug-124");
  assert.equal(await named("gallery-mcp", "gallery"), "gallery-gallery-mcp");

  // The name it goes by doesn't say which worktree it is either.
  config(main, { name: "tickets" });
  assert.equal(await named("bug-125", "tickets"), "tickets-bug-125");
});

test("a worktree knows its main checkout, and uses its portmates.json", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "gallery");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  const about = async (dir: string) => {
    const { name, mainDir, apps } = await findProject(dir);
    return [name, mainDir, apps[0]?.publicPort];
  };
  assert.deepEqual(await about(tree), ["gallery-fix", main, 3000]);
  config(main, { apps: { web: { port: 3005 } } });
  assert.deepEqual(await about(tree), ["gallery-fix", main, 3005]);
  assert.deepEqual(await about(folder(tree, "src")), ["gallery-fix", main, 3005]);
  assert.deepEqual(await about(main), ["gallery", undefined, 3005]);
  assert.equal(existsSync(join(tree, "portmates.json")), false, "never copied");

  config(tree, { apps: { web: { port: 3006 } } });
  assert.deepEqual(await about(tree), ["gallery-fix", main, 3006], "its own goes first");

  // One for a folder inside makes that folder a project, here as well as there.
  config(folder(main, "apps", "admin"), { name: "admin", apps: { web: { port: 3007 } } });
  const admin = folder(tree, "apps", "admin");
  assert.equal((await findProject(folder(admin, "src"))).dir, admin);
  assert.deepEqual(await about(admin), ["admin-fix", main, 3007]);

  config(folder(main, "apps", "admin"), "{");
  await assert.rejects(findProject(admin), (error: Error) =>
    error.message.startsWith(join(main, "apps", "admin", "portmates.json")),
  );
});

test("the branch is read from HEAD", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "bakery");
  const tree = join(root, "tree");
  git(main, "worktree", "add", "-q", "-b", "codex/fix-ui", tree);
  const branch = async (dir: string) => {
    const found = await findGit(dir);
    return found && (await readBranch(found));
  };
  assert.equal(await branch(tree), "codex/fix-ui");
  git(tree, "checkout", "-q", "--detach");
  assert.equal(await branch(tree), null);
  assert.equal(await branch(folder(root, "plain")), null);
});

test("worktrees of a bare repository are named after it", async (t) => {
  const root = tempFolder(t);
  const source = repository(root, "source");
  for (const [bare, tree] of [
    ["bakery.git", "one"],
    ["salon/.bare", "salon/two"],
  ] as const) {
    git(root, "clone", "-q", "--bare", source, join(root, bare));
    git(join(root, bare), "worktree", "add", "-q", "-b", basename(tree), join(root, tree));
  }
  const one = await findProject(join(root, "one"));
  assert.deepEqual([one.name, one.mainDir], ["bakery-one", join(root, "bakery.git")]);
  const two = await findProject(join(root, "salon/two"));
  assert.deepEqual([two.name, two.mainDir], ["salon-two", join(root, "salon/.bare")]);
});

test("a submodule is its own checkout, not a worktree", async (t) => {
  const root = tempFolder(t);
  const library = repository(root, "library");
  const main = repository(root, "bakery");
  git(main, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "lib");
  const project = await findProject(join(main, "lib"));
  assert.deepEqual([project.dir, project.name], [join(main, "lib"), "lib"]);
});

test("an empty .git folder is not a repository", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  mkdirSync(join(dir, ".git"));
  const inner = folder(dir, "inner");
  assert.equal((await findProject(inner)).dir, inner);
});

test("a folder with portmates.json wins over the repository", async (t) => {
  const root = tempFolder(t);
  const repo = repository(root, "bakery");
  const app = folder(repo, "apps", "admin");
  config(app, { name: "Bakery Admin", apps: { admin: { port: 3001 }, api: { port: 8787 } } });
  assert.deepEqual(await findProject(folder(app, "src")), {
    dir: app,
    name: "bakery-admin",
    apps: [
      { app: "admin", publicPort: 3001 },
      { app: "api", publicPort: 8787 },
    ],
    portsFile: join(app, "portmates.json"),
    marked: true,
  });

  config(root, { name: "outside" });
  assert.equal(
    (await findProject(repo)).name,
    "bakery",
    "a config above the repository is ignored",
  );
});

test("a configured name still gets the worktree's folder", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "salon-cloud");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  config(tree, { name: "salon" });
  assert.equal((await findProject(tree)).name, "salon-fix");
});

test("mistakes in portmates.json name the file, the problem and the fix", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const web = { port: 3000 };
  const cases: [unknown, RegExp][] = [
    ["{ nope", /could not be read as JSON/],
    [[], /must be a JSON object/],
    [{ port: 3000 }, /"port" is not a setting/],
    [{ name: 3 }, /"name" must be text/],
    [{ name: "!!" }, /"name" must be text/],
    [{ name: "Portmates" }, /reserved/],
    [{ apps: {} }, /at least one app/],
    [{ apps: [web] }, /at least one app/],
    [{ apps: { "1": web } }, /"1" can't be an app's name/],
    [{ apps: { web: 3000 } }, /app "web" needs a port from 1024 to 65535/],
    [{ apps: { web: { port: "3000" } } }, /needs a port/],
    [{ apps: { web: { port: 80 } } }, /needs a port/],
    [{ apps: { web: { port: 65536 } } }, /needs a port/],
    [{ apps: { web: { port: 42500 } } }, /keeps for itself/],
    [{ apps: { web: { port: 3000, host: "x" } } }, /"host" is not a setting of app "web"/],
    [{ apps: { web, admin: web } }, /"web" and "admin" both use port 3000/],
  ];
  for (const [value, message] of cases) {
    config(dir, value);
    await assert.rejects(findProject(dir), (error: Error) => {
      assert.ok(error instanceof PortmatesError);
      assert.ok(error.message.startsWith(join(dir, "portmates.json")), error.message);
      assert.match(error.message, message);
      return true;
    });
  }
  config(dir, { $schema: "x", name: "ok" });
  assert.equal((await findProject(dir)).name, "ok");
});
