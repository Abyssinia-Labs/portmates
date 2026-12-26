import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Context } from "../../src/commands/context.ts";
import type { PortAction } from "../../src/dashboard/state.ts";
import type { DashboardOptions } from "../../src/dashboard.ts";
import { LABEL, openLoginItem } from "../../src/login-item.ts";
import { type Checkout, PortmatesError, type Program } from "../../src/types.ts";
import { config, folder, tempFolder } from "../registry/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

const terminal = {
  input: process.stdin,
  output: process.stdout,
} as unknown as NonNullable<Context["terminal"]>;
const vite: Program = { pid: 900, command: "node", dir: null, startedAt: 1 };

/** Opens a fake dashboard with one stopped project, shop, and uses it as `use` says. */
async function setUp(t: TestContext) {
  const root = tempFolder(t);
  const tools = fake(root, { terminal, ...proxyOn3000 });
  const shop = await tools.context.registry.ensure(folder(root, "shop"));
  const inDashboard = async (use: (options: DashboardOptions) => Promise<void>) => {
    tools.calls.length = 0;
    tools.context.runDashboard = async (options) => {
      await use(options);
      return 3;
    };
    // Whatever the functions print would show up here, and they must not print.
    assert.deepEqual(await tools.portmates(), { code: 3, out: "", err: "" });
  };
  return { ...tools, shop, inDashboard };
}

const refusal = (message: RegExp) => (error: Error) => {
  assert.ok(error instanceof PortmatesError);
  assert.match(error.message, message);
  return true;
};

test("no command opens the dashboard only in a terminal", async (t) => {
  const { portmates, calls, context } = fake(tempFolder(t));
  const help = await portmates();
  assert.equal(help.code, 2);
  assert.match(help.err, /\(no command\) .*\n(.*\n)* {2}stop \[name\] /);

  context.terminal = terminal;
  assert.deepEqual(await portmates(), { code: 0, out: "", err: "" });
  assert.deepEqual(calls, ["runDashboard"]);
  assert.equal((await portmates("--help")).out, help.err);
  assert.deepEqual(calls, ["runDashboard"]);
});

test("the dashboard gets the terminal, the state and the simple actions", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  context.color = true;
  await inDashboard(async (options) => {
    assert.equal(options.input, terminal.input);
    assert.equal(options.output, terminal.output);
    assert.equal(options.homeDir, "/Users/someone");
    assert.equal(options.color, true);
    assert.deepEqual(await options.readStatus(), {
      projects: [{ checkout: shop, state: "stopped", hasOutput: false }],
      ports: [{ port: 3000, holder: { kind: "proxy" } }],
      plainLocalhost: [],
      resume: [],
      idleHours: 4,
      finished: new Map(),
    });
    const plain = async () => (await options.readStatus()).plainLocalhost;
    await options.setDefault("shop", [3000]);
    assert.deepEqual(await plain(), [{ port: 3000, name: "shop" }]);
    await options.setDefault(null, [3001]);
    assert.deepEqual(await plain(), [{ port: 3000, name: "shop" }], "another port");
    await options.setDefault(null, [3000]);
    assert.deepEqual(await plain(), []);
    await assert.rejects(options.setDefault("nope", [3000]), refusal(/no project called "nope"/));
    await options.openWindow(shop);
    await options.stopProject(shop);
  });
  assert.deepEqual(calls, ["openWindow shop", "stopProject shop"]);
});

test("forgetting there makes the same checks as the command", async (t) => {
  const { inDashboard, context, calls, running, shop } = await setUp(t);
  const names = async () => (await context.registry.read()).checkouts.map(({ name }) => name);
  await inDashboard(async ({ forget }) => {
    running.add("shop");
    await assert.rejects(forget(shop), refusal(/started just now/));
    running.clear();
    assert.deepEqual(calls, []);

    const { removeProfile } = context;
    context.removeProfile = () => Promise.reject(new PortmatesError("Its window is open."));
    await assert.rejects(forget(shop), refusal(/^Its window is open\.$/));
    assert.deepEqual(await names(), ["shop"]);

    context.removeProfile = removeProfile;
    await forget(shop);
    assert.deepEqual(calls, ["removeProfile shop", "removeOutput shop"]);
    assert.deepEqual(await names(), []);
    await assert.rejects(forget(shop), refusal(/no project called "shop"/));
  });
});

test("starting there also starts the proxy, and says which of the two failed", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  const start = { command: ["bun", "run", "dev"], cwd: shop.dir };
  await inDashboard(async ({ startProject, readOutput }) => {
    await startProject(shop, start);
    assert.deepEqual(calls.splice(0).sort(), [
      "ensureProxy",
      `startInBackground shop: bun run dev in ${shop.dir}`,
    ]);

    context.ensureProxy = () => Promise.reject(new Error("no node"));
    await assert.rejects(
      startProject(shop, start),
      refusal(/^shop was started, but .*proxy.*: no node$/),
    );
    context.startInBackground = () => Promise.reject(new PortmatesError("It ended at once."));
    await assert.rejects(startProject(shop, start), refusal(/^It ended at once\.$/));

    context.readOutput = async (name) => `${name} says \x1b[1mhi`;
    assert.equal(await readOutput(shop), "shop says \x1b[1mhi");
  });
});

test("stopping a program brings the proxy back when a project runs", async (t) => {
  const { inDashboard, context, calls, running } = await setUp(t);
  await inDashboard(async ({ stopProgram }) => {
    await stopProgram(vite, 3000);
    assert.deepEqual(calls.splice(0), ["stopProgram 900 on 3000"]);
    running.add("shop");
    await stopProgram(vite, 3000);
    assert.deepEqual(calls.splice(0), ["stopProgram 900 on 3000", "ensureProxy"]);

    const { stopProgram: stops } = context;
    context.stopProgram = () => Promise.reject(new PortmatesError("It didn't end."));
    await assert.rejects(stopProgram(vite, 3000), refusal(/^It didn't end\.$/));
    assert.deepEqual(calls, []);

    context.stopProgram = stops;
    context.ensureProxy = () => Promise.reject(new Error("no node"));
    await assert.rejects(
      stopProgram(vite, 3000),
      refusal(/The program was stopped and port 3000 is free, but .*proxy.*: no node$/),
    );
  });
});

test("moving stops the program first, and then starts its project", async (t) => {
  const { inDashboard, context, calls, running, shop } = await setUp(t);
  const start = { command: ["vite", "--port", "{3000}"], cwd: shop.dir };
  await inDashboard(async ({ moveProject }) => {
    const move = () => moveProject(vite, 3000, shop, start);
    await move();
    const [first, ...rest] = calls.splice(0);
    assert.equal(first, "stopProgram 900 on 3000");
    assert.deepEqual(rest.sort(), [
      "ensureProxy",
      `startInBackground shop: vite --port {3000} in ${shop.dir}`,
    ]);

    running.add("shop");
    await assert.rejects(move(), refusal(/^shop runs through Portmates by now, so nothing was/));
    running.clear();
    assert.deepEqual(calls, []);

    const { stopProgram } = context;
    context.stopProgram = () => Promise.reject(new PortmatesError("It is another process."));
    await assert.rejects(move(), refusal(/^It is another process\.$/));
    assert.deepEqual(calls, [], "nothing was started");

    context.stopProgram = stopProgram;
    context.startInBackground = () => Promise.reject(new PortmatesError("It ended at once."));
    await assert.rejects(move(), (error: Error) => {
      refusal(/^shop was stopped, but .* isn't running now\. .*press enter to try again/)(error);
      assert.match(
        error.message,
        /run it yourself: cd \S+ && vite --port 3000\nIt ended at once\.$/,
      );
      return true;
    });

    context.startInBackground = async () => {};
    context.ensureProxy = () => Promise.reject(new Error("no node"));
    await assert.rejects(move(), refusal(/^shop was started, but .*proxy.*: no node$/));
  });
});

test("since when nobody uses a project comes from the proxy, and only about this run", async (t) => {
  const { inDashboard, context, shop } = await setUp(t);
  const { registry } = context;
  const startedAt = Date.now();
  await registry.setRun("shop", { pid: process.pid, startedAt, background: true });
  await inDashboard(async ({ readStatus, setKeepOn }) => {
    const read = async (proxy: ReturnType<typeof context.proxyStatus>) => {
      context.proxyStatus = () => proxy;
      const { projects, idleHours } = await readStatus();
      return [projects[0]?.unusedSince, idleHours];
    };
    const proxy = { pid: 1, ports: [3000], version: "1.2.3" };
    assert.deepEqual(await read({ ...proxy, unused: { shop: startedAt + 5 } }), [startedAt + 5, 4]);
    assert.deepEqual(await read({ ...proxy, unused: { shop: startedAt - 5 } }), [undefined, 4]);
    assert.deepEqual(await read({ ...proxy, unused: {} }), [undefined, 4]);
    assert.deepEqual(await read(proxy), [undefined, 4], "one that doesn't tell");
    assert.deepEqual(
      await read({ pid: 1, ports: [3000] }),
      [undefined, 0],
      "one that never stops any",
    );
    assert.deepEqual(await read(null), [undefined, 4]);

    await setKeepOn(shop, true);
    assert.equal((await readStatus()).projects[0]?.checkout.keepOn, true);
    await setKeepOn(shop, false);
    assert.equal((await readStatus()).projects[0]?.checkout.keepOn, undefined);
  });
});

test("after a stop, the next read looks at the port afresh", async (t) => {
  const { inDashboard, context } = await setUp(t);
  const root = context.cwd;
  const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const api = folder(root, "api");
  config(api, { apps: { web: { port } } });
  await context.registry.ensure(api);

  context.isOurProxy = async (port) => port === 3000;
  // Both pids stay alive, so only forgetting can bring the second one up.
  let pid = process.pid;
  context.findListeners = async () => [{ pid, command: "node", address: "127.0.0.1", port }];
  context.findProgram = async (pid) => ({ ...vite, pid });
  await inDashboard(async ({ readStatus, stopProgram, stopProject }) => {
    const holder = async () => {
      const { ports } = await readStatus();
      const found = ports.find((each) => each.port === port)?.holder;
      return found?.kind === "program" ? found.program.pid : found;
    };
    assert.equal(await holder(), process.pid);
    pid = process.ppid;
    assert.equal(await holder(), process.pid, "remembered");
    await stopProgram(vite, port);
    assert.equal(await holder(), process.ppid);

    pid = process.pid;
    context.stopProject = () => Promise.reject(new PortmatesError("It didn't end."));
    const [checkout] = (await context.registry.read()).checkouts;
    await assert.rejects(stopProject(checkout as Checkout));
    assert.equal(await holder(), process.pid, "also after a stop that failed");
  });
});

test("the setup there is saved as the command does it, unless something changed", async (t) => {
  const { inDashboard, context, shop } = await setUp(t);
  const write = (scripts: object) =>
    writeFileSync(join(shop.dir, "package.json"), JSON.stringify({ scripts }));
  const saved = async () => (await context.registry.read()).checkouts[0]?.setup;
  write({ dev: "vite", convex: "convex dev", test: "vitest" });
  await inDashboard(async ({ readScripts, saveSetup }) => {
    const scripts = await readScripts(shop);
    assert.deepEqual(
      scripts.map(({ name, text }) => [name, text]),
      [
        ["dev", "vite"],
        ["convex", "convex dev"],
        ["test", "vitest"],
      ],
    );
    write({ dev: "vite", convex: "convex dev", test: "another one" });
    await saveSetup(shop, { start: "dev", extras: ["convex"], scripts });
    const setup = {
      start: { command: ["npm", "run", "dev"], cwd: shop.dir },
      extras: [{ name: "convex", command: ["npm", "run", "convex"] }],
    };
    assert.deepEqual(await saved(), setup, "only the chosen scripts have to be the same");

    const choice = { extras: [], scripts };
    await assert.rejects(saveSetup(shop, choice), refusal(/shop changed in the meantime/));
    const now = { ...shop, setup };
    write({ dev: "vite", convex: "convex deploy" });
    await assert.rejects(
      saveSetup(now, { start: "dev", extras: ["convex"], scripts }),
      refusal(/scripts of shop changed in the meantime, so nothing was saved/),
    );
    assert.deepEqual(await saved(), setup);
    await saveSetup(now, choice);
    assert.equal(await saved(), undefined, "nothing chosen is as before any choice");
  });
});

test("resuming there starts each as it ran last, and the proxy once", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  const { registry } = context;
  const blog = await registry.ensure(folder(context.cwd, "blog"));
  const extras = [{ name: "convex", command: ["npm", "run", "convex"] }];
  for (const { name, dir } of [shop, blog]) {
    const start = { command: ["make"], cwd: dir, ...(name === "shop" && { extras }) };
    const run = { pid: process.pid, startedAt: 1000, background: true, start };
    await registry.setRun(name, run);
    await registry.setRun(name, null);
    await registry.setSetup(name, { extras: [{ name: "later", command: ["x"] }] });
  }
  const checkouts = async () => (await registry.read()).checkouts;
  await inDashboard(async ({ resume }) => {
    await resume(await checkouts());
    assert.deepEqual(calls.splice(0).sort(), [
      "ensureProxy",
      `startInBackground blog: make in ${blog.dir}`,
      `startInBackground shop: make in ${shop.dir} with npm run convex`,
    ]);

    const stale = (await checkouts()).map((checkout) =>
      checkout.name === "blog" && checkout.lastRun
        ? { ...checkout, lastRun: { ...checkout.lastRun, command: ["old"] } }
        : checkout,
    );
    await assert.rejects(
      resume(stale),
      refusal(/^1 of 2 projects were started\.\nblog changed in the meantime, so it was not/),
    );
    assert.equal(calls.splice(0).filter((call) => call.startsWith("start")).length, 1);

    context.ensureProxy = () => Promise.reject(new Error("no node"));
    await assert.rejects(
      resume(await checkouts()),
      refusal(/were started, but .*proxy.*: no node$/),
    );
  });
});

test("stopping all there stops them together, whatever happens to one", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  const blog = await context.registry.ensure(folder(context.cwd, "blog"));
  await inDashboard(async ({ stopAll }) => {
    await stopAll([shop, blog]);
    assert.deepEqual(calls.splice(0), ["stopProject shop with all", "stopProject blog with all"]);
    const { stopProject } = context;
    context.stopProject = async (checkout, how) => {
      if (checkout.name === "shop") throw new Error("Not ended.");
      await stopProject(checkout, how);
    };
    await assert.rejects(
      stopAll([shop, blog]),
      refusal(/^1 of 2 projects were stopped\.\nshop: Not ended\.$/),
    );
    assert.deepEqual(calls, ["stopProject blog with all"]);
  });
});

test("forgetting the gone ones there looks at each folder again", async (t) => {
  const { inDashboard, context, shop } = await setUp(t);
  const names = async () => (await context.registry.read()).checkouts.map(({ name }) => name);
  const others: Checkout[] = [];
  for (const name of ["a", "b"]) {
    others.push(await context.registry.ensure(folder(context.cwd, name)));
    rmSync(join(context.cwd, name), { recursive: true });
  }
  const { removeProfile } = context;
  context.removeProfile = async (name) => {
    if (name === "a") throw new PortmatesError("The window of a is open.");
    await removeProfile(name);
  };
  await inDashboard(async ({ clear }) => {
    await assert.rejects(
      clear([shop, ...others], []),
      refusal(/^1 of 3 .* forgotten\.\nshop was kept, because .* there again\.\nThe window of a/),
    );
  });
  assert.deepEqual(await names(), ["shop", "a"]);
});

test("an unexpected failure reaches the dashboard as a message, with its cause", async (t) => {
  const { inDashboard, context, shop } = await setUp(t);
  const bug = new TypeError("bug");
  context.openWindow = () => Promise.reject(bug);
  await inDashboard(async ({ openWindow }) => {
    await assert.rejects(openWindow(shop), (error: Error) => {
      assert.ok(error instanceof PortmatesError);
      assert.deepEqual([error.message, error.cause], ["bug", bug]);
      return true;
    });
  });
});

/** Has it run once, and stopped, so that it is known how it starts. */
async function ranOnce(context: Context, { name, dir }: Checkout, more: object = {}) {
  const start = { command: ["vite", "--port", "{3000}"], cwd: dir, ...more };
  const run = { pid: process.pid, startedAt: 1000, background: true, start };
  await context.registry.setRun(name, run);
  await context.registry.setRun(name, null);
  return start;
}

const readOne = async ({ registry }: Context, name: string): Promise<Checkout> => {
  const found = (await registry.read()).checkouts.find((checkout) => checkout.name === name);
  assert.ok(found);
  return found;
};

test("starting at login is chosen there as the command does it", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  const { loginItem } = context;
  await inDashboard(async ({ setAutostart }) => {
    await assert.rejects(setAutostart(shop, true), refusal(/hasn't run here yet/));
    assert.deepEqual(calls, []);
    await ranOnce(context, shop);
    context.loginItem = { ...loginItem, problems: async () => ["It is turned off."] };
    const now = await readOne(context, "shop");
    assert.deepEqual(await setAutostart(now, true), ["It is turned off."]);
    assert.equal((await readOne(context, "shop")).autostart, true);
    assert.deepEqual(await setAutostart(now, false), []);
    assert.equal((await readOne(context, "shop")).autostart, undefined);
  });
  assert.deepEqual(calls, ["install login item", "remove login item"]);
});

test("that nothing starts at login is known from the real login item, and not asked anew", async (t) => {
  const { inDashboard, context, shop } = await setUp(t);
  const root = context.cwd;
  const launchctl = join(root, "launchctl");
  const answer = (state: string) => {
    writeFileSync(
      launchctl,
      `#!/bin/sh\necho x >>"${root}/asked"\necho '"${LABEL}" => ${state}'\n`,
    );
    chmodSync(launchctl, 0o755);
  };
  const agents = join(root, "agents");
  mkdirSync(agents);
  answer("disabled");
  const real = openLoginItem({ agents, launchctl });
  let asked = 0;
  // Looking for a login shell takes long, and isn't what this is about.
  context.loginItem = {
    ...real,
    check: async () => "yes",
    problems: (marked) => {
      asked += 1;
      return real.problems(marked);
    },
  };
  await inDashboard(async ({ readStatus, setAutostart }) => {
    const isOff = async () => (await readStatus()).loginItemOff;
    assert.equal(await isOff(), undefined);
    assert.equal(asked, 0, "no project starts at login");
    await ranOnce(context, shop);
    await setAutostart(await readOne(context, "shop"), true);
    asked = 0;
    assert.deepEqual([await isOff(), await isOff(), asked], [true, true, 1]);
    answer("enabled");
    await setAutostart(await readOne(context, "shop"), true);
    assert.equal(await isOff(), undefined);
  });
  context.loginItem = { ...real, problems: () => Promise.reject(new Error("no launchctl")) };
  await inDashboard(async ({ readStatus }) => {
    const { projects, loginItemOff } = await readStatus();
    assert.deepEqual([projects.length, loginItemOff], [1, undefined], "the rest is still shown");
  });
});

test("what ran before is offered while only projects run that start at login", async (t) => {
  const { inDashboard, context, running, shop } = await setUp(t);
  const { registry } = context;
  const blog = await registry.ensure(folder(context.cwd, "blog"));
  const docs = await registry.ensure(folder(context.cwd, "docs"));
  for (const checkout of [shop, blog]) {
    const start = { command: ["make"], cwd: checkout.dir };
    // Cut off by a restart: its run is still there, and nothing runs.
    await registry.setRun(checkout.name, {
      pid: 999_999,
      startedAt: Date.now(),
      background: true,
      start,
    });
  }
  await registry.setAutostart("docs", true);
  const startedAt = Date.now();
  await registry.setRun("docs", { pid: process.pid, startedAt, background: true });
  running.add("docs");
  await inDashboard(async ({ readStatus }) => {
    const resume = async () => ((await readStatus()).resume ?? []).toSorted();
    assert.deepEqual(await resume(), ["blog", "shop"]);
    await registry.setAutostart(docs.name, false);
    assert.deepEqual(await resume(), [], "the person started one");
  });
});

test("setting a port there restarts a project in the background, and only that", async (t) => {
  const { inDashboard, context, calls, shop } = await setUp(t);
  const { registry } = context;
  const extras = [{ name: "convex", command: ["npm", "run", "convex"] }];
  const start = { command: ["vite", "--port", "{3000}"], cwd: shop.dir, extras };
  const run = (background: boolean) =>
    registry.setRun("shop", { pid: process.pid, startedAt: Date.now(), background, start });
  const change = async (more: Partial<PortAction> = {}): Promise<PortAction> => ({
    kind: "setPort",
    checkout: await readOne(context, "shop"),
    port: 5100,
    owner: "shop",
    ...more,
  });
  const chosen = async () => (await readOne(context, "shop")).chosenPort;
  const restarted = [
    "stopProject shop",
    "ensureProxy",
    `startInBackground shop: vite --port {5100} in ${shop.dir} with npm run convex`,
  ];
  const sorted = () => {
    const [first, ...rest] = calls.splice(0);
    return [first, ...rest.sort()];
  };
  await inDashboard(async ({ setPort }) => {
    await run(false);
    await setPort(await change());
    assert.deepEqual([await chosen(), calls], [5100, []], "one in a terminal goes on");

    await registry.setPort("shop", null);
    await run(true);
    await setPort(await change());
    assert.deepEqual([await chosen(), sorted()], [5100, restarted]);

    await registry.setPort("shop", 5200);
    await setPort(await change({ isSet: true }));
    assert.deepEqual([await chosen(), sorted()], [5200, restarted], "only started again");

    await registry.setPort("shop", null);
    const { stopProject } = context;
    context.stopProject = () => Promise.reject(new PortmatesError("It didn't end."));
    await assert.rejects(
      setPort(await change()),
      refusal(/^shop is set to port 5100, but it still runs as before: It didn't end\.$/),
    );
    assert.deepEqual([await chosen(), calls], [5100, []]);

    context.stopProject = stopProject;
    context.startInBackground = () => Promise.reject(new PortmatesError("It ended at once."));
    await assert.rejects(
      setPort(await change()),
      refusal(
        /^shop is set to port 5100, but shop could not .* press enter .*\nIt ended at once\.$/,
      ),
    );
  });
});

test("stop ends a running project, and is content with a stopped one", async (t) => {
  const { portmates, context, calls, running } = await setUp(t);
  context.proxyPorts = () => []; // It would say that it gives them back.
  assert.deepEqual(await portmates("stop", "shop"), {
    code: 0,
    out: "shop isn't running.\n",
    err: "",
  });
  assert.deepEqual(calls, []);

  running.add("shop");
  const stopped: Checkout[] = [];
  context.stopProject = async (checkout) => {
    stopped.push(checkout);
  };
  assert.deepEqual(await portmates("stop", "Shop"), { code: 0, out: "Stopped shop.\n", err: "" });
  assert.deepEqual(stopped, (await context.registry.read()).checkouts);

  context.stopProject = () => Promise.reject(new PortmatesError("It didn't end."));
  assert.deepEqual(await portmates("stop", "shop"), { code: 1, out: "", err: "It didn't end.\n" });

  const unknown = await portmates("stop", "nope");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no project called "nope"\. There is shop\./);
});
