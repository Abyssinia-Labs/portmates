import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Checkout, PortmatesError } from "../../src/types.ts";
import { config, folder, git, repository, tempFolder, useOwnPorts } from "../registry/helpers.ts";
import { fake } from "./fakes.ts";

const extras = [{ name: "dev:convex", command: ["convex", "dev"] }];

/** Three projects that run, whose stopping does to the registry what the real one does. */
async function setUp(t: TestContext) {
  const root = tempFolder(t);
  const tools = fake(root);
  const { registry } = tools.context;
  const names = ["blog", "shop", "wiki"];
  for (const name of names) {
    const cwd = folder(root, name);
    await registry.ensure(cwd);
    const start = { command: ["vite", name], cwd, extras };
    await registry.setRun(name, { pid: process.pid, startedAt: Date.now(), start });
    tools.running.add(name);
  }
  const { stopProject } = tools.context;
  tools.context.stopProject = async (checkout, how) => {
    await stopProject(checkout, how);
    await registry.noteStop(checkout.name, process.pid, how === "all" ? "all" : "one");
    await registry.setRun(checkout.name, null);
    tools.running.delete(checkout.name);
  };
  return { ...tools, root, names };
}

test("a stop with nothing to stop gives back the ports that the proxy kept", async (t) => {
  const { portmates, context, names, running } = await setUp(t);
  context.proxyPorts = () => [3000, 5173];
  const released = async () => (await context.registry.read()).portsReleasedAt;
  for (const name of names) {
    await context.registry.noteStop(name, process.pid, "idle");
    await context.registry.setRun(name, null);
  }
  running.clear();
  assert.equal(await released(), undefined, "stopping what nobody used keeps them");

  running.add("blog");
  assert.equal((await portmates("stop", "shop")).out, "shop isn't running.\n");
  assert.equal(await released(), undefined, "one still runs");
  running.clear();
  const all = await portmates("stop", "--all");
  assert.equal(
    all.out,
    "No project is running.\nPortmates gives back localhost:3000 and localhost:5173.\n",
  );
  assert.ok(await released());
  assert.match((await portmates("stop", "shop")).out, /isn't running\.\nPortmates gives back/);
});

test("stop --all stops them at once, and resume starts exactly those again", async (t) => {
  const { portmates, calls, context, root, running } = await setUp(t);
  assert.equal((await portmates("stop", "wiki")).out, "Stopped wiki.\n");
  // Each waits until all have been asked, so one after another would never end.
  const { stopProject } = context;
  let asked = 0;
  let allAsked = () => {};
  const everyone = new Promise<void>((resolve) => (allAsked = resolve));
  context.stopProject = async (checkout, how) => {
    if (++asked === 2) allAsked();
    await everyone;
    await stopProject(checkout, how);
  };
  calls.length = 0;
  const { code, out } = await portmates("stop", "--all");
  assert.equal(code, 0);
  assert.deepEqual(calls.sort(), ["stopProject blog with all", "stopProject shop with all"]);
  assert.match(out, /Stopped blog\..*portmates resume/s);
  assert.equal((await portmates("stop", "--all")).out, "No project is running.\n");

  // One that a person has started since doesn't keep the other from being resumed.
  running.add("blog");
  calls.length = 0;
  const resumed = await portmates("resume");
  assert.equal(resumed.out, "Started shop in the background with: vite shop, with dev:convex\n");
  assert.deepEqual(calls.sort(), [
    "ensureProxy",
    `startInBackground shop: vite shop in ${join(root, "shop")} with convex dev`,
  ]);
});

test("one that fails doesn't keep the others from stopping or starting", async (t) => {
  const { portmates, context, running, names } = await setUp(t);
  const { stopProject, startInBackground } = context;
  context.stopProject = async (checkout, how) => {
    if (checkout.name === "shop") throw new PortmatesError("shop hasn't ended.");
    await stopProject(checkout, how);
  };
  const stopped = await portmates("stop", "--all");
  assert.deepEqual([stopped.code, stopped.err], [1, "shop hasn't ended.\n"]);
  assert.deepEqual([...running], ["shop"]);

  context.startInBackground = async (checkout, start) => {
    if (checkout.name === "blog") throw new PortmatesError("It ended at once.");
    await startInBackground(checkout, start);
  };
  context.ensureProxy = () => Promise.reject(new PortmatesError("No proxy."));
  const { code, out, err } = await portmates("resume");
  assert.equal(code, 1);
  assert.equal(out, "Started wiki in the background with: vite wiki, with dev:convex\n");
  assert.match(err, /blog: It ended at once\.\nThe proxy didn't start.*No proxy\./);
  assert.equal(names.length, 3);
});

test("with nothing to resume, resume says so and starts nothing", async (t) => {
  const { portmates, calls, running } = await setUp(t);
  const { code, out } = await portmates("resume");
  assert.equal(code, 0);
  assert.match(out, /nothing to resume/);
  assert.deepEqual([calls, running.size], [[], 3]);
});

test("stop without a name is about the current folder", async (t) => {
  const { portmates, calls, context, root } = await setUp(t);
  context.cwd = folder(root, "shop");
  assert.equal((await portmates("stop")).out, "Stopped shop.\n");
  assert.equal((await portmates("stop")).out, "shop isn't running.\n");
  context.cwd = folder(root, "other");
  const { code, out } = await portmates("stop");
  assert.deepEqual([code, out], [0, "This folder's project isn't running.\n"]);
  assert.deepEqual(calls, ["stopProject shop"]);
});

test("forget --gone asks once, naming the folders, and keeps the others", async (t) => {
  const root = tempFolder(t);
  const { portmates, context, calls, running } = fake(root);
  const { registry } = context;
  const names = async () => (await registry.read()).checkouts.map(({ name }) => name);
  for (const name of ["a", "b", "back", "kept", "runs"]) await registry.ensure(folder(root, name));
  assert.match((await portmates("forget", "--gone")).out, /nothing to forget/);

  for (const name of ["a", "b", "back", "runs"]) rmSync(join(root, name), { recursive: true });
  running.add("runs");
  assert.match((await portmates("forget", "--gone")).err, /these 3 projects.*Add --yes/s);
  context.confirm = async (question) => {
    assert.equal(question, "Forget these 3 projects?");
    return false;
  };
  const declined = await portmates("forget", "--gone");
  assert.equal(declined.code, 1);
  assert.ok(declined.out.includes(`  a  ${join(root, "a")}\n`));
  assert.match(declined.out, /disk that isn't connected.*Nothing was changed/s);
  assert.deepEqual(calls, []);

  // A disk is connected while the question is open, and one window is still open.
  context.confirm = async () => Boolean(folder(root, "back"));
  const { removeProfile } = context;
  context.removeProfile = async (name) => {
    if (name === "a") throw new PortmatesError("Its window is open.");
    await removeProfile(name);
  };
  const { code, out, err } = await portmates("forget", "--gone");
  assert.deepEqual([code, err], [1, "Its window is open.\n"]);
  assert.match(out, /Forgot b\.\nback was kept/);
  assert.deepEqual(await names(), ["a", "back", "kept", "runs"]);
});

test("list --json has every field for every project", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  config(main, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", "-b", "fix-ui", tree);
  git(main, "checkout", "-q", "--detach");
  const { portmates, context, running } = fake(root);
  const { registry } = context;
  await registry.ensure(main);
  await registry.ensure(tree);
  const [shop, fix] = (await useOwnPorts()) as [Checkout, Checkout];
  const start = { command: ["vite", "it's"], cwd: main };
  await registry.setRun("shop", {
    ...{ pid: process.pid, startedAt: Date.now(), background: true, start },
    extras: [{ name: "dev:convex", state: "failed" }],
    elsewhere: [5173],
  });
  await registry.setKeepOn("shop-fix", true);
  await registry.setDefault("shop-fix");
  await registry.setAutostart("shop-fix", true);
  running.add("shop");
  const { code, out } = await portmates("list", "--json");
  assert.equal(code, 0);
  const apps = (name: string, { ports }: typeof shop) =>
    ports.map(({ app, publicPort: port, privatePort }) => ({
      ...{ app, port, url: `http://${name}.localhost:${port}`, privatePort },
      plainLocalhost: name === "shop-fix",
    }));
  assert.deepEqual(JSON.parse(out), {
    version: 1,
    idleHours: 4,
    projects: [
      {
        name: "shop",
        state: "starting",
        restarting: false,
        dir: main,
        branch: null,
        gone: false,
        worktreeOf: null,
        apps: apps("shop", shop),
        background: true,
        extras: [{ name: "dev:convex", state: "failed" }],
        elsewhere: [5173],
        keepOn: false,
        autostart: false,
        idleStopped: null,
        finished: null,
        start: null,
        missingScript: null,
        worktreeScript: null,
        installInWorktrees: false,
        cleanUp: false,
      },
      {
        name: "shop-fix",
        state: "stopped",
        restarting: false,
        dir: tree,
        branch: "fix-ui",
        gone: false,
        worktreeOf: "shop",
        apps: apps("shop-fix", fix),
        background: null,
        extras: null,
        elsewhere: null,
        keepOn: true,
        autostart: true,
        idleStopped: false,
        finished: false,
        start: { command: "vite 'it'\\''s'", guessed: true, extras: [], from: "main" },
        missingScript: null,
        worktreeScript: null,
        installInWorktrees: false,
        cleanUp: false,
      },
    ],
  });
  rmSync(tree, { recursive: true });
  const gone = JSON.parse((await portmates("list", "--json")).out).projects[1];
  assert.deepEqual(
    [gone.gone, gone.branch, gone.worktreeOf, gone.start],
    [true, null, "shop", null],
  );

  await registry.noteStop("shop", process.pid, "idle");
  await registry.setRun("shop", null);
  running.clear();
  await registry.setIdleHours(0);
  const { idleHours, projects } = JSON.parse((await portmates("list", "--json")).out);
  assert.deepEqual([idleHours, projects[0].name, projects[0].idleStopped], [0, "shop", true]);
});
