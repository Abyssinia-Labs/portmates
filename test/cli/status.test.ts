import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { type AddressInfo, createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { home, outputFile } from "../../src/paths.ts";
import { openRegistry, watchRunning } from "../../src/registry.ts";
import {
  findOutside,
  findStart,
  readProjects,
  readScripts,
  readStatus,
  type StatusSources,
  watchStatus,
} from "../../src/status.ts";
import type { Checkout, LastRun, Listener, Program, RegistryState } from "../../src/types.ts";
import type { UsageWatch } from "../../src/usage.ts";
import { config, folder, git, repository, tempFolder } from "../registry/helpers.ts";
import { freePort } from "../runner/helpers.ts";

type Run = NonNullable<Checkout["run"]>;

async function listen(t: TestContext, port = 0): Promise<Server> {
  const server = createServer((socket) => socket.destroy()).listen(port, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server;
}

const portOf = (server: Server): number => (server.address() as AddressInfo).port;

async function close(server: Server): Promise<void> {
  server.close();
  await once(server, "close");
}

/** A port something listens on until the test ends. */
const takenPort = async (t: TestContext): Promise<number> => portOf(await listen(t));

const project = (name: string, ports: [number, number][], startedAt?: number): Checkout => ({
  name,
  dir: `/projects/${name}`,
  ports: ports.map(([publicPort, privatePort], i) => ({ app: `app${i}`, publicPort, privatePort })),
  run: startedAt === undefined ? null : { pid: 100, startedAt },
});

/** Sources for these projects. Everything slow, and every change, fails the test. */
function sources(checkouts: Checkout[], overrides: Partial<StatusSources> = {}): StatusSources {
  const never = (what: string) => () => assert.fail(`${what} was called`);
  const state: RegistryState = { version: 1, checkouts, defaultName: null };
  return {
    registry: {
      read: async () => state,
      ensure: never("ensure"),
      setRun: never("setRun"),
      noteStop: never("noteStop"),
      noteExtra: never("noteExtra"),
      setRestart: never("setRestart"),
      setSetup: never("setSetup"),
      setWorktreeScript: never("setWorktreeScript"),
      setInstallInWorktrees: never("setInstallInWorktrees"),
      setCleanUp: never("setCleanUp"),
      noteInstalling: never("noteInstalling"),
      noteInstalled: never("noteInstalled"),
      setPort: never("setPort"),
      noteRun: never("noteRun"),
      setKeepOn: never("setKeepOn"),
      releasePorts: never("releasePorts"),
      setAutostart: never("setAutostart"),
      setIdleHours: never("setIdleHours"),
      setDefault: never("setDefault"),
      remove: never("remove"),
    },
    isRunning: ({ run }) => run !== null,
    isOurProxy: async () => false,
    findListeners: never("findListeners"),
    findProgram: never("findProgram"),
    parents: never("parents"),
    ...overrides,
  };
}

const noUsage: UsageWatch = { of: () => new Map() };

const program = (pid: number, dir: string | null): Program => ({
  pid,
  command: "node",
  dir,
  startedAt: 1,
});
const at = (port: number, pid: number, address = "127.0.0.1"): Listener => ({
  pid,
  command: "node",
  address,
  port,
});

test("with our proxy or nobody on every port, no slow program is started", async (t) => {
  const [proxied, free] = [await takenPort(t), await freePort()];
  const answering = await takenPort(t);
  const checkouts = [
    project("zebra", [[free, 1024]]),
    project("shop", [[proxied, answering]], Date.now() - 1000),
    project("ant", [[proxied, 1024]]),
    project("blog", [[proxied, answering]], Date.now() - 5000),
  ];
  const status = await readStatus(
    sources(checkouts, { isOurProxy: async (port) => port === proxied }),
  );
  assert.deepEqual(
    status.projects.map(({ checkout, state }) => [checkout.name, state]),
    [
      ["blog", "ready"],
      ["shop", "ready"],
      ["ant", "stopped"],
      ["zebra", "stopped"],
    ],
  );
  assert.deepEqual(
    status.ports,
    [
      { port: proxied, holder: { kind: "proxy" } },
      { port: free, holder: { kind: "nobody" } },
    ].sort((a, b) => a.port - b.port),
  );
  assert.deepEqual(status.plainLocalhost, []);
});

test("a watch adds what running projects use, and forgetting keeps it", async (t) => {
  const [port, up] = [await freePort(), await takenPort(t)];
  const asked: string[][] = [];
  const usage = { memory: 1024, cpu: 12.5 };
  const watch = watchStatus(
    sources([
      project("shop", [[port, up]], Date.now()),
      project("blog", [[port, up]], Date.now()),
      project("ant", [[port, up]]),
    ]),
    () => [],
    {
      of: (running) => {
        asked.push(running.map(({ name }) => name).sort());
        // blog wasn't measured yet.
        return new Map([["shop", usage]]);
      },
    },
  );
  const used = async () =>
    new Map((await watch.read()).projects.map((one) => [one.checkout.name, one.usage]));
  const expected = new Map([
    ["shop", usage],
    ["blog", undefined],
    ["ant", undefined],
  ]);
  assert.deepEqual(await used(), expected);
  watch.forget();
  assert.deepEqual(await used(), expected);
  assert.deepEqual(asked, Array(2).fill(["blog", "shop"]));
});

test("ready needs every app; not answering is starting first, then silent", async (t) => {
  const [port, up, down] = [await freePort(), await takenPort(t), await freePort()];
  const status = await readStatus(
    sources([
      project("ready", [[port, up]], Date.now() - 300_000),
      project(
        "silent",
        [
          [port, up],
          [port, down],
        ],
        Date.now() - 200_000,
      ),
      project("starting", [[port, down]], Date.now()),
    ]),
  );
  assert.deepEqual(
    status.projects.map(({ checkout, state }) => [checkout.name, state]),
    [
      ["ready", "ready"],
      ["silent", "silent"],
      ["starting", "starting"],
    ],
  );
});

test("a project that answers elsewhere says so until its own port answers", async (t) => {
  const root = tempFolder(t);
  const [port, down, up] = [await freePort(), await freePort(), await takenPort(t)];
  const read = async (privatePort: number, elsewhere: number[]) => {
    const shop = project("shop", [[port, privatePort]], Date.now());
    if (shop.run) shop.run.elsewhere = elsewhere;
    const { projects } = await readStatus(sources([{ ...shop, dir: root }]));
    return projects[0];
  };
  const wrong = await read(down, [5100]);
  assert.equal(wrong?.state, "starting");
  assert.deepEqual(wrong?.wrongPort, {
    expected: [port],
    found: [5100],
    file: join(root, "portmates.json"),
    config: '{ "apps": { "app0": { "port": 5100 } } }',
    shared: false,
    isGuess: false,
    choose: { name: "shop", port: 5100, isMain: false },
  });
  assert.equal((await read(up, [5100]))?.wrongPort, undefined);
  assert.equal((await read(down, []))?.wrongPort, undefined);
});

test("reading an empty registry shows port 3000 and creates nothing", async (t) => {
  tempFolder(t);
  const status = await readStatus(
    // Our proxy "has" 3000, so the real port isn't looked at.
    sources([], { registry: openRegistry(), isOurProxy: async () => true }),
  );
  assert.deepEqual(status, {
    projects: [],
    ports: [{ port: 3000, holder: { kind: "proxy" } }],
    plainLocalhost: [],
    resume: [],
    idleHours: 4,
  });
  assert.equal(existsSync(home()), false);
});

test("a project's own server on a public port is that project's", async (t) => {
  const port = await takenPort(t);
  const { ports } = await readStatus(
    sources([project("shop", [[port, await freePort()]], Date.now())], {
      findListeners: async (asked) => {
        assert.deepEqual(asked, [port]);
        return [at(port, 102, "*")];
      },
      parents: async () =>
        new Map([
          [102, 101],
          [101, 100],
        ]),
    }),
  );
  assert.deepEqual(ports, [{ port, holder: { kind: "project", name: "shop" } }]);
});

test("a program from outside is named after its project, without registering it", async (t) => {
  const root = tempFolder(t);
  const port = await takenPort(t);
  const bakery = repository(root, "bakery");
  const tree = join(root, "fix-ui");
  git(bakery, "worktree", "add", "-q", tree);
  const named = folder(root, "with-config");
  config(named, { name: "Salon" });
  const broken = folder(root, "broken");
  config(broken, "{");
  const plain = folder(root, "postgres-data");
  const gone = folder(root, "gone");
  rmSync(gone, { recursive: true });

  const registered: Checkout = { ...project("my-plain", [[port, 1024]]), dir: plain };
  const taken: Checkout = { ...project("salon", [[port, 1024]]), dir: "/elsewhere" };
  const nameOf = async (dir: string | null, checkouts: Checkout[]) => {
    const { ports } = await readStatus(
      sources(checkouts, {
        findListeners: async () => [at(port, 900)],
        findProgram: async (pid) => program(pid, dir),
      }),
    );
    const holder = ports[0]?.holder;
    assert.ok(holder?.kind === "program");
    assert.deepEqual(holder.program, program(900, dir));
    const known = checkouts.find((checkout) => checkout.name === holder.project);
    if (holder.project !== undefined) assert.ok(known?.dir === dir, "only its own folder's");
    return known ? `${holder.name}, registered` : holder.name;
  };
  const other = [project("other", [[port, 1024]])];
  assert.equal(await nameOf(folder(bakery, "apps", "web"), other), "bakery");
  assert.equal(await nameOf(folder(tree, "src"), other), "bakery-fix-ui");
  assert.equal(await nameOf(named, other), "salon");
  assert.equal(await nameOf(named, [taken]), "salon-2", "salon is another project");
  assert.equal(await nameOf(plain, [registered]), "my-plain, registered");
  for (const dir of [plain, gone, broken, null]) assert.equal(await nameOf(dir, other), "node");
  assert.equal(existsSync(home()), false);
});

test("programs from a project's own folder that have its ports, beside our proxy too", async (t) => {
  const root = tempFolder(t);
  const shop = repository(root, "shop");
  const tree = join(shop, ".claude", "fix");
  git(shop, "worktree", "add", "-q", tree);
  const dirs = new Map([
    [1, "/"], // Our proxy.
    [2, folder(shop, "apps", "web")],
    [3, tree],
    [4, root],
    [5, null],
    [7, shop],
  ]);
  const running = [{ ...project("shop", [[3000, 1024]], 1), dir: shop }];
  const look = (listeners: Listener[], taken = [3000, 3001]) =>
    findOutside(shop, [3000, 3001, 3005], running, {
      isTaken: async (port) => taken.includes(port),
      findListeners: async (ports) => {
        assert.deepEqual(ports, taken);
        return listeners;
      },
      findProgram: async (pid) => (dirs.has(pid) ? program(pid, dirs.get(pid) ?? null) : null),
      // 100 is the project's own run.
      parents: async () => new Map([[7, 100]]),
    });
  const others = [at(3000, 1), at(3000, 3), at(3000, 4), at(3000, 5), at(3000, 6), at(3000, 7)];
  assert.deepEqual(await look(others), []);
  const own = [at(3001, 2, "*"), at(3000, 2, "*"), at(3000, 2, "::1")];
  assert.deepEqual(await look([...others, ...own]), [
    { program: program(2, folder(shop, "apps", "web")), ports: [3000, 3001] },
  ]);
  assert.deepEqual(
    await findOutside(shop, [3000], running, {
      ...sources([]),
      isTaken: async () => false,
    }),
    [],
    "no slow program is started for a free port",
  );
});

test("our own proxy, slow to answer at first, is not taken for a stranger", async (t) => {
  const port = await takenPort(t);
  let asked = 0;
  const { ports } = await readStatus(
    sources([project("shop", [[port, 1024]])], {
      isOurProxy: async () => ++asked > 1,
      findListeners: async () => [at(port, 900)],
    }),
  );
  assert.deepEqual(ports, [{ port, holder: { kind: "proxy" } }]);
});

test("of several programs, the one that localhost reaches is shown", async (t) => {
  const port = await takenPort(t);
  const holder = async (ended: number[]) => {
    const { ports } = await readStatus(
      sources([project("shop", [[port, 1024]])], {
        findListeners: async () => [at(port, 1, "::1"), at(port, 2, "*"), at(port, 3)],
        findProgram: async (pid) => (ended.includes(pid) ? null : program(pid, null)),
      }),
    );
    return ports[0]?.holder;
  };
  const is = (pid: number) => ({ kind: "program", name: "node", program: program(pid, null) });
  assert.deepEqual(await holder([]), is(3));
  assert.deepEqual(await holder([3]), is(2));
  assert.deepEqual(await holder([3, 2]), is(1));
  assert.deepEqual(await holder([3, 2, 1]), { kind: "nobody" });
});

test("a failed look at the ports fails the read", async (t) => {
  const port = await takenPort(t);
  const broken = sources([project("shop", [[port, 1024]])], {
    findListeners: () => Promise.reject(new Error("no lsof")),
  });
  await assert.rejects(readStatus(broken), /no lsof/);
});

test("watchRunning asks once per run while it is asked often enough", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  let checks = 0;
  let answer = true;
  const isRunning = watchRunning(() => {
    checks++;
    return answer;
  });
  const shop = project("shop", [[1024, 1025]]);
  assert.equal(isRunning(shop), false);
  assert.equal(checks, 0);

  shop.run = { pid: process.pid, startedAt: 1 };
  for (; now < 60_000; now += 2000) assert.equal(isRunning(shop), true);
  assert.equal(checks, 1);
  now += 60_000;
  answer = false;
  assert.equal(isRunning(shop), false, "after a long pause the pid may be another process");
  assert.equal(checks, 2);
  now += 2000;
  assert.equal(isRunning(shop), false);
  assert.equal(checks, 2);

  answer = true;
  shop.run = { pid: process.pid, startedAt: 2 };
  assert.equal(isRunning(shop), true, "a new run is asked about");
  assert.equal(checks, 3);
});

test("a holder that lsof doesn't show is unknown, but only after a second look", async (t) => {
  const server = await listen(t);
  const port = portOf(server);
  let looks: (() => Promise<Listener[]>)[] = [];
  const holder = async (overrides: Partial<StatusSources> = {}) => {
    const { ports } = await readStatus(
      sources([project("shop", [[port, 1024]])], {
        findListeners: async () => (looks.shift() ?? assert.fail("a third look"))(),
        findProgram: async (pid) => program(pid, null),
        ...overrides,
      }),
    );
    assert.equal(looks.length, 0);
    return ports[0]?.holder;
  };
  const nothing = async () => [];
  looks = [nothing, nothing];
  assert.deepEqual(await holder(), { kind: "unknown" });

  looks = [nothing, async () => [at(port, 900)]];
  assert.equal((await holder())?.kind, "program", "it only started after the first look");

  let asked = 0;
  looks = [nothing, nothing];
  assert.deepEqual(await holder({ isOurProxy: async () => ++asked > 1 }), { kind: "proxy" });

  const ends = async () => {
    await close(server);
    return [];
  };
  looks = [ends];
  assert.deepEqual(await holder(), { kind: "nobody" }, "it ended while we looked");
});

/** Watches one port, held by a process that lives as long as this one, and counts what is asked. */
function watched(port: number, overrides: Partial<StatusSources> = {}, proxyPorts: number[] = []) {
  const asked = { looks: 0, programs: 0, proxy: 0 };
  const found = { pid: process.pid };
  const all = sources([project("shop", [[port, 1024]])], {
    isOurProxy: async () => {
      asked.proxy++;
      return false;
    },
    findListeners: async () => {
      asked.looks++;
      return [at(port, found.pid)];
    },
    findProgram: async (pid) => {
      asked.programs++;
      return program(pid, null);
    },
    ...overrides,
  });
  const watch = watchStatus(all, () => proxyPorts, noUsage);
  const holder = async () => (await watch.read()).ports[0]?.holder;
  return { asked, found, watch, holder };
}
const holds = (pid: number) => ({ kind: "program", name: "node", program: program(pid, null) });

test("while the same program holds a port, it is looked up only now and then", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const { asked, holder } = watched(await takenPort(t));
  for (; now < 30_000; now += 2000) assert.deepEqual(await holder(), holds(process.pid));
  assert.deepEqual(asked, { looks: 1, programs: 1, proxy: 1 });
  now = 31_000;
  assert.deepEqual(await holder(), holds(process.pid));
  assert.deepEqual(asked, { looks: 2, programs: 2, proxy: 2 });
});

test("a holder that ended is looked up again at once, though the port still answers", async (t) => {
  const { asked, found, holder } = watched(await takenPort(t));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  t.after(() => child.kill("SIGKILL"));
  await once(child, "spawn");
  found.pid = child.pid as number;
  assert.deepEqual(await holder(), holds(found.pid));
  child.kill("SIGKILL");
  await once(child, "exit");
  found.pid = process.pid;
  assert.deepEqual(await holder(), holds(process.pid));
  assert.equal(asked.looks, 2);
});

test("a port that was given up is nobody's at once, and looked up when it is taken", async (t) => {
  const server = await listen(t);
  const port = portOf(server);
  const { asked, holder } = watched(port);
  assert.deepEqual(await holder(), holds(process.pid));
  await close(server);
  assert.deepEqual(await holder(), { kind: "nobody" });
  assert.equal(asked.looks, 1);
  await listen(t, port);
  assert.deepEqual(await holder(), holds(process.pid));
  assert.equal(asked.looks, 2);
});

test("our proxy is seen as soon as it says it has the port", async (t) => {
  const proxyPorts: number[] = [];
  let proxy = false;
  const port = await takenPort(t);
  const { asked, holder } = watched(port, { isOurProxy: async () => proxy }, proxyPorts);
  assert.deepEqual(await holder(), holds(process.pid));
  proxyPorts.push(port);
  assert.deepEqual(await holder(), holds(process.pid), "what it says is checked");
  proxy = true;
  assert.deepEqual(await holder(), { kind: "proxy" });
  assert.equal(asked.looks, 1);

  // It writes down its ports a moment after opening them.
  proxyPorts.length = 0;
  assert.deepEqual(await holder(), { kind: "proxy" });
});

test("forget makes the next read look afresh, whatever is still under way", async (t) => {
  const port = await takenPort(t);
  let pid = process.pid;
  let looks = 0;
  let release = () => {};
  const { watch, holder } = watched(port, {
    findListeners: async () => {
      looks++;
      const listeners = [at(port, pid)];
      if (looks === 1) await new Promise<void>((resolve) => (release = resolve));
      return listeners;
    },
  });
  const slow = watch.read();
  while (looks === 0) await new Promise(setImmediate);
  watch.forget();
  release();
  await slow;
  pid = process.ppid;
  assert.deepEqual(await holder(), holds(process.ppid));
  assert.deepEqual(await holder(), holds(process.ppid));
  assert.equal(looks, 2);
  watch.forget();
  await holder();
  assert.equal(looks, 3);
});

test("a project's own server is remembered only as long as its run lasts", async (t) => {
  const port = await takenPort(t);
  const shop = project("shop", [[port, 1024]], Date.now());
  shop.run = { pid: process.pid, startedAt: Date.now() };
  let looks = 0;
  const watch = watchStatus(
    sources([shop], {
      findListeners: async () => {
        looks++;
        return [at(port, process.pid)];
      },
      parents: async () => new Map(),
      findProgram: async (pid) => program(pid, null),
    }),
    () => [],
    noUsage,
  );
  const holder = async () => (await watch.read()).ports[0]?.holder;
  assert.deepEqual(await holder(), { kind: "project", name: "shop" });
  assert.deepEqual(await holder(), { kind: "project", name: "shop" });
  assert.equal(looks, 1);
  shop.run = null;
  assert.deepEqual(await holder(), holds(process.pid), "left behind by the run");
});

test("an unknown holder is remembered too", async (t) => {
  let looks = 0;
  const { holder } = watched(await takenPort(t), {
    findListeners: async () => {
      looks++;
      return [];
    },
  });
  for (let i = 0; i < 4; i++) assert.deepEqual(await holder(), { kind: "unknown" });
  assert.equal(looks, 2);
});

const withScripts = (dir: string, scripts: unknown) =>
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));

test("the ones that don't run: last used first, then by name", async (t) => {
  tempFolder(t);
  const lastRun = (startedAt: number, failed = false) => ({
    command: ["x"],
    cwd: "/",
    startedAt,
    background: true,
    failed,
  });
  const old: Checkout = { ...project("old", [[1024, 1025]]), lastRun: lastRun(1) };
  const recent: Checkout = { ...project("recent", [[1024, 1025]]), lastRun: lastRun(3, true) };
  // Recorded by the previous version, and killed before it could clear its run.
  const crashed = project("crashed", [[1024, 1025]], 2);
  const { projects } = await readStatus(
    sources([project("b", [[1024, 1025]]), old, project("a", [[1024, 1025]]), crashed, recent], {
      isRunning: () => false,
      isOurProxy: async () => true,
    }),
  );
  assert.deepEqual(
    projects.map(({ checkout, state }) => [checkout.name, state]),
    [
      ["recent", "failed"],
      ["crashed", "stopped"],
      ["old", "stopped"],
      ["a", "stopped"],
      ["b", "stopped"],
    ],
  );
});

test("a project starts as it did last, unless that folder is gone", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  withScripts(dir, { dev: "vite" });
  const web = folder(dir, "apps", "web");
  const lastRun = {
    command: ["wrangler", "dev", "--port", "{3000}"],
    cwd: web,
    startedAt: 1,
    background: false,
    failed: false,
  };
  const { command } = lastRun;
  assert.deepEqual(await findStart({ dir, lastRun }, []), {
    command,
    cwd: web,
    guessed: false,
    from: "last",
  });
  rmSync(web, { recursive: true });
  const guess = { command: ["npm", "run", "dev"], cwd: dir, guessed: true, from: "package" };
  assert.deepEqual(await findStart({ dir, lastRun }, []), guess);
  rmSync(dir, { recursive: true });
  assert.equal(await findStart({ dir, lastRun: { ...lastRun, cwd: dir } }, []), null);
  assert.equal(await findStart({ dir }, []), null);
});

test("without an earlier run, package.json and the lock file decide", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  const guess = async () => (await findStart({ dir }, []))?.command.join(" ");
  assert.equal(await guess(), undefined);
  for (const nothing of [{}, { dev: "" }, { dev: 1 }, { build: "x" }, null, "dev"]) {
    withScripts(dir, nothing);
    assert.equal(await guess(), undefined, JSON.stringify(nothing));
  }
  writeFileSync(join(dir, "package.json"), "{");
  assert.equal(await guess(), undefined);

  withScripts(dir, { start: "node ." });
  assert.equal(await guess(), "npm run start");
  withScripts(dir, { start: "node .", dev: "bun --filter web dev" });
  writeFileSync(join(root, "yarn.lock"), "");
  assert.equal(await guess(), "npm run dev", "a lock file outside the folder doesn't count");
  for (const [lock, manager] of [
    ["yarn.lock", "yarn"],
    ["pnpm-lock.yaml", "pnpm"],
    ["bun.lock", "bun"],
  ]) {
    writeFileSync(join(dir, lock as string), "");
    assert.equal(await guess(), `${manager} run dev`);
  }

  const linked = folder(root, "linked");
  symlinkSync(join(dir, "package.json"), join(linked, "package.json"));
  assert.equal(await findStart({ dir: linked }, []), null, "a link out of the folder");
});

const lastRun = (command: string[], cwd: string): LastRun => ({
  command,
  cwd,
  startedAt: Date.now(),
  background: true,
  failed: false,
});

/** A repository, a worktree of it, and what the registry has about them. */
function setUpTree(t: TestContext) {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", "-b", "fix-ui", tree);
  const checkouts: [Checkout, Checkout] = [
    { ...project("shop", [[1024, 1025]]), dir: main },
    { ...project("shop-fix", [[1024, 1026]]), dir: tree, mainDir: main },
  ];
  return { root, main, tree, checkouts };
}

test("what starts: chosen, then last, then as the main checkout, then package.json", async (t) => {
  const { main, tree, checkouts } = setUpTree(t);
  const [shop, fix] = checkouts;
  const start = async () => {
    const found = await findStart(fix, checkouts);
    return found && [found.command.join(" "), found.cwd, found.from, found.guessed];
  };
  assert.equal(await start(), null);
  withScripts(tree, { dev: "vite" });
  assert.deepEqual(await start(), ["npm run dev", tree, "package", true]);

  folder(main, "web");
  shop.lastRun = lastRun(["vite", "--port", "{3000}"], join(main, "web"));
  assert.deepEqual(await start(), ["npm run dev", tree, "package", true], "no such folder here");
  folder(tree, "web");
  assert.deepEqual(await start(), ["vite --port {3000}", join(tree, "web"), "main", true]);
  shop.setup = { start: { command: ["bun", "run", "dev"], cwd: main }, extras: [] };
  assert.deepEqual(await start(), ["bun run dev", tree, "main", true]);

  fix.lastRun = lastRun(["last"], tree);
  assert.deepEqual(await start(), ["last", tree, "last", false]);
  fix.setup = { start: { command: ["chosen"], cwd: tree }, extras: [] };
  assert.deepEqual(await start(), ["chosen", tree, "setup", false]);
});

test("a command that names the main checkout's folder isn't taken over", async (t) => {
  const { main, tree, checkouts } = setUpTree(t);
  const [shop, fix] = checkouts;
  const from = async (...command: string[]) => {
    shop.lastRun = lastRun(command, main);
    return (await findStart(fix, checkouts))?.from;
  };
  withScripts(tree, { dev: "vite" });
  assert.equal(await from("node", join(main, "server.js")), "package");
  assert.equal(await from("node", `--config=${main}`), "package");
  assert.equal(await from("sh", "-c", `cd '${main}' && vite`), "package");
  assert.equal(await from("node", `${main}-tools/run.js`), "main");
});

test("extras come from this checkout's own setup, whatever the command comes from", async (t) => {
  const { main, tree, checkouts } = setUpTree(t);
  const [shop, fix] = checkouts;
  const convex = { name: "dev:convex", command: ["npm", "run", "dev:convex"] };
  shop.setup = { start: { command: ["vite"], cwd: main }, extras: [convex] };
  assert.equal("extras" in ((await findStart(fix, checkouts)) ?? {}), false, "never from main");

  // They ran with it last, but aren't chosen any more.
  fix.lastRun = { ...lastRun(["vite"], tree), extras: [convex] };
  assert.equal("extras" in ((await findStart(fix, checkouts)) ?? {}), false);
  fix.setup = { extras: [convex] };
  fix.lastRun = lastRun(["vite"], tree);
  assert.deepEqual(await findStart(fix, checkouts), {
    command: ["vite"],
    cwd: tree,
    extras: [convex],
    guessed: false,
    from: "last",
  });
});

test("status says the branch, the main checkout, and which folders are gone", async (t) => {
  const { main, tree, checkouts } = setUpTree(t);
  git(main, "checkout", "-q", "-b", "trunk");
  const [shop, { mainDir: _, ...fix }] = checkouts;
  const gone = { ...project("gone", [[1024, 1027]]), dir: join(tree, "nope"), mainDir: main };
  const watch = watchStatus(
    sources([shop, fix, gone], { isOurProxy: async () => true }),
    () => [1024],
    noUsage,
  );
  const look = async () =>
    (await watch.read()).projects.map(({ checkout, branch, gone }) => [
      checkout.name,
      branch,
      checkout.mainDir,
      gone,
    ]);
  assert.deepEqual(await look(), [
    ["gone", undefined, main, true],
    ["shop", "trunk", undefined, undefined],
    ["shop-fix", "fix-ui", main, undefined],
  ]);
  git(tree, "checkout", "-q", "-b", "other");
  assert.equal((await look())[2]?.[1], "other");
  git(tree, "checkout", "-q", "--detach");
  assert.equal((await look())[2]?.[1], undefined);

  // A deleted worktree whose folder stayed behind is no longer on any branch.
  rmSync(join(tree, ".git"));
  const left = await readStatus(
    sources([{ ...fix, dir: folder(main, "left"), mainDir: main }], {
      isOurProxy: async () => true,
    }),
  );
  assert.equal(left.projects[0]?.branch, undefined);
});

test("resume: what was cut off or stopped with all others, this week, while nothing runs", async (t) => {
  const root = tempFolder(t);
  const day = 24 * 3600_000;
  const having = (name: string, last: Partial<LastRun>, run: Partial<Run> | null = null) => {
    const cwd = folder(root, name);
    const ran = { ...lastRun(["vite"], cwd), ...last };
    const { startedAt, command } = ran;
    const recorded = run && { pid: 1, startedAt, start: { command, cwd }, ...run };
    return { ...project(name, [[1024, 1025]]), dir: cwd, lastRun: ran, run: recorded };
  };
  const now = Date.now();
  const checkouts: Checkout[] = [
    having("all", { resume: true, startedAt: now - 5 * day, endedAt: now - 4 * day }),
    having("long", { resume: true, startedAt: now - 20 * day, endedAt: now - 1 * day }),
    having("old", { resume: true, startedAt: now - 9 * day, endedAt: now - 8 * day }),
    having("ended", {}),
    having("cut-off", { startedAt: now - 2 * day }, {}),
    having("stopped-alone", {}, { stop: "one" }),
    having("idle", {}, { stop: "idle" }),
    // Started long ago, but in use until it was cut off.
    having("in-use", { startedAt: now - 20 * day }, { usedAt: now - 3 * day }),
    having("moved", { resume: true, cwd: join(root, "nowhere") }),
    project("never", [[1024, 1025]]),
  ];
  const read = (isRunning: StatusSources["isRunning"]) =>
    readStatus(sources(checkouts, { isRunning, isOurProxy: async () => true }));
  assert.deepEqual((await read(() => false)).resume, ["long", "cut-off", "in-use", "all"]);
  assert.deepEqual((await read(({ name }) => name === "ended")).resume, []);
  const { resume } = await readProjects(
    sources(checkouts, { isRunning: ({ name }) => name === "all" }),
  );
  assert.deepEqual(
    resume,
    ["long", "cut-off", "in-use"],
    "the command also works beside a running project",
  );
});

test("the scripts to choose from, in the file's order", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  assert.deepEqual(await readScripts(dir), []);
  assert.deepEqual(await readScripts(join(dir, "nope")), []);
  withScripts(dir, { "dev:convex": "convex dev", dev: "vite", empty: " ", "--help": "x", n: 1 });
  writeFileSync(join(dir, "bun.lock"), "");
  assert.deepEqual(await readScripts(dir), [
    { name: "dev:convex", text: "convex dev", command: ["bun", "run", "dev:convex"] },
    { name: "dev", text: "vite", command: ["bun", "run", "dev"] },
  ]);
});

test("package.json is only read again after a change", async (t) => {
  const root = tempFolder(t);
  const checkouts = Array.from({ length: 5 }, (_, i) => {
    const dir = folder(root, `tree-${i}`);
    withScripts(dir, { dev: "vite" });
    return { ...project(`tree-${i}`, [[1024, 1025]]), dir };
  });
  const [first] = checkouts;
  assert.ok(first);
  const watch = watchStatus(
    sources(checkouts, { isOurProxy: async () => true }),
    () => [1024],
    noUsage,
  );
  const starts = async () =>
    (await watch.read()).projects.map(({ start }) => start?.command.join(" "));

  const reads = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  t.after(() => {
    reads.mock.restore();
    syncBuiltinESMExports();
  });
  assert.deepEqual(await starts(), Array(5).fill("npm run dev"));
  assert.equal(reads.mock.callCount(), 5);
  await starts();
  await starts();
  assert.equal(reads.mock.callCount(), 5);

  writeFileSync(join(first.dir, "bun.lock"), "");
  assert.deepEqual(await starts(), ["bun run dev", ...Array(4).fill("npm run dev")]);
  withScripts(first.dir, { start: "vite" });
  assert.equal((await starts())[0], "bun run start");
  assert.equal(reads.mock.callCount(), 7);
});

test("output is there when a background run printed something", async (t) => {
  tempFolder(t);
  const [port, up] = [await freePort(), await takenPort(t)];
  const run = (name: string, background?: boolean): Checkout => ({
    ...project(name, [[port, up]]),
    run: { pid: 1, startedAt: Date.now(), ...(background !== undefined && { background }) },
  });
  const checkouts = [
    run("background", true),
    run("terminal", false),
    run("earlier-version"),
    project("stopped", [[port, up]]),
    project("silent", [[port, up]]),
    project("none", [[port, up]]),
  ];
  folder(dirname(outputFile("any")));
  for (const { name } of checkouts) {
    if (name !== "none") writeFileSync(outputFile(name), name === "silent" ? "" : "hello");
  }
  const { projects } = await readStatus(sources(checkouts));
  const having = projects.filter(({ hasOutput }) => hasOutput).map(({ checkout }) => checkout.name);
  assert.deepEqual(having.sort(), ["background", "stopped"]);
});
