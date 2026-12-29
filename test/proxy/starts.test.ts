import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cantStartPage } from "../../src/proxy/start-pages.ts";
import { startTools } from "../../src/proxy/starts.ts";
import type { Checkout } from "../../src/types.ts";
import { listIsHidden } from "../connection-list.ts";
import { FakeRegistry } from "./helpers.ts";

const tools = startTools(new FakeRegistry());

test("a connection counts as the person's own only when macOS says so", {
  skip: listIsHidden,
}, async (t) => {
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createServer().listen(0, host);
    await once(server, "listening");
    t.after(() => server.close());
    const { port } = server.address() as { port: number };
    const client = connect(port, host);
    const [socket] = (await once(server, "connection")) as [Socket];
    t.after(() => client.destroy());
    assert.equal(await tools.isOwnUser(socket), true, host);
    const getuid = process.getuid as () => number;
    process.getuid = () => 0;
    assert.equal(await tools.isOwnUser(socket), false, "the server's user isn't the client's");
    process.getuid = getuid;
    // Another connection than any that there is.
    const other = { remotePort: socket.remotePort, localPort: 1 } as Socket;
    assert.equal(await tools.isOwnUser(other), false);
    assert.equal(await tools.isOwnUser({} as Socket), false, "it is closed already");
  }
});

test("plans a start as `portmates start` does", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "portmates starts-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = (name: string, content: object, more: Partial<Checkout> = {}): Checkout => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(content));
    const ports = [{ app: "web", publicPort: 3111, privatePort: 1 }];
    return { name, dir, ports, run: null, ...more };
  };
  const plan = (checkout: Checkout) => tools.plan(checkout, [checkout]);

  const dev = { scripts: { dev: "node server.js" } };
  const lastRun = {
    command: ["node", "x"],
    cwd: root,
    startedAt: 1,
    background: true,
    failed: false,
  };
  const bakery = project("bakery", dev, { lastRun });
  const ready = await plan(bakery);
  assert.equal(ready.kind, "ready");
  assert.deepEqual(ready.kind === "ready" && ready.start.command, ["node", "x"]);
  assert.equal(ready.kind === "ready" && ready.start.guessed, false);

  const guess = await plan(project("cafe", dev));
  assert.equal(guess.kind === "ready" && guess.start.guessed, true);

  const deli = project("deli", { ...dev, dependencies: { left: "1.0.0" } });
  writeFileSync(join(deli.dir, "bun.lock"), "");
  assert.equal((await plan(deli)).kind, "dependencies");
  assert.equal((await plan(project("eatery", {}))).kind, "unknown");
  assert.equal((await plan({ ...bakery, dir: join(root, "nowhere") })).kind, "gone");

  // What was chosen for all worktrees counts here too, and nothing else starts without it.
  const inn = project("inn", dev, { worktreeScript: "dev:local", lastRun });
  mkdirSync(join(inn.dir, ".git"));
  writeFileSync(join(inn.dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  const worktree = (name: string, content: object): Checkout => {
    const git = join(inn.dir, ".git", "worktrees", name);
    mkdirSync(git, { recursive: true });
    writeFileSync(join(git, "commondir"), "../..\n");
    writeFileSync(join(git, "HEAD"), `ref: refs/heads/${name}\n`);
    const tree = project(name, content, { mainDir: inn.dir, lastRun });
    writeFileSync(join(tree.dir, ".git"), `gitdir: ${git}\n`);
    return tree;
  };
  const planIn = (tree: Checkout) => tools.plan(tree, [inn, tree]);
  const chosen = await planIn(worktree("inn-new", { scripts: { "dev:local": "node local.js" } }));
  assert.ok(chosen.kind === "ready");
  assert.deepEqual([chosen.start.command.at(-1), chosen.start.guessed], ["dev:local", false]);
  // Its packages: only with a lockfile, and by itself only when that was chosen.
  const local = { scripts: { "dev:local": "node local.js" }, dependencies: { left: "1.0.0" } };
  const bare = worktree("inn-bare", local);
  writeFileSync(join(bare.dir, "package-lock.json"), "{}");
  const refused = await planIn(bare);
  assert.ok(refused.kind === "dependencies");
  assert.deepEqual([refused.needed?.isChosen, refused.needed?.main], [false, "inn"]);
  inn.installInWorktrees = true;
  const installs = await planIn(bare);
  assert.ok(installs.kind === "ready");
  assert.deepEqual(installs.install, ["npm", "ci"]);
  delete inn.installInWorktrees;

  const missing = await planIn(worktree("inn-old", dev));
  assert.ok(missing.kind === "problem");
  assert.match(missing.message, /^inn-old can't be started: .*start with dev:local/);
  const page = cantStartPage({ name: "inn-old", checkout: inn } as never, missing);
  assert.equal(page.posts, undefined, "no button");
});
