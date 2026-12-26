import assert from "node:assert/strict";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { asTyped, type Context } from "../../src/commands/context.ts";
import { type Checkout, type Listener, PortmatesError } from "../../src/types.ts";
import { config, folder, git, repository, tempFolder, useOwnPorts } from "../registry/helpers.ts";
import { fake, privatePort } from "./fakes.ts";

/** The current folder is shop, a project that has a dev script but isn't registered. */
function setUp(t: TestContext) {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  writeFileSync(join(dir, "package.json"), '{ "scripts": { "dev": "vite" } }');
  writeFileSync(join(dir, "bun.lock"), "");
  const tools = fake(dir);
  const names = async () => (await tools.context.registry.read()).checkouts.map(({ name }) => name);
  return { ...tools, root, dir, names };
}

test("start repeats the last run, and starts the proxy", async (t) => {
  const { portmates, calls, context, dir, root } = setUp(t);
  await context.registry.ensure(dir);
  const web = folder(dir, "apps", "web");
  const start = { command: ["vite", "--name", "it's me"], cwd: web };
  await context.registry.setRun("shop", { pid: process.pid, startedAt: Date.now(), start });
  await context.registry.setRun("shop", null);

  context.cwd = root;
  const { code, out, err } = await portmates("start", "Shop");
  assert.deepEqual([code, err], [0, ""]);
  assert.match(
    out,
    /^Started shop in the background with: vite --name 'it'\\''s me', in .*\/web\n/,
  );
  assert.match(out, /portmates output shop.*portmates stop shop/);
  assert.deepEqual(calls.sort(), [
    "ensureProxy",
    `startInBackground shop: vite --name it's me in ${web}`,
  ]);
});

test("start uses the current folder, and says when it guesses", async (t) => {
  const { portmates, calls, context, dir, names } = setUp(t);
  context.cwd = folder(dir);
  const { code, out } = await portmates("start");
  assert.equal(code, 0);
  assert.match(
    out,
    /^There is no earlier run of shop.*guess from its package\.json: bun run dev\n/,
  );
  assert.match(out, /\nStarted shop in the background with: bun run dev\n/);
  assert.ok(calls.includes(`startInBackground shop: bun run dev in ${dir}`));
  assert.deepEqual(await names(), ["shop"]);
});

test("start leaves a running project alone", async (t) => {
  const { portmates, calls, context, dir, running } = setUp(t);
  await context.registry.ensure(dir);
  running.add("shop");
  const already = { code: 0, out: "shop is already running.\n", err: "" };
  assert.deepEqual(await portmates("start"), already);
  assert.deepEqual(await portmates("start", "shop"), already);
  assert.deepEqual(calls, []);
});

test("start explains why it can't", async (t) => {
  const { portmates, calls, context, dir, root, names } = setUp(t);
  const fails = async (message: RegExp, ...argv: string[]) => {
    const { code, out, err } = await portmates(...argv);
    assert.deepEqual([code, out], [1, ""]);
    assert.match(err, message);
  };
  context.cwd = folder(root, "empty");
  await fails(
    /doesn't know how to start this project.*portmates start -- <command>\n.*--port \{3000\}/,
    "start",
  );
  assert.deepEqual(await names(), [], "a folder that can't be started isn't registered");
  await fails(/no project called "nope"/, "start", "nope");

  await context.registry.ensure(context.cwd);
  await fails(
    /doesn't know how to start empty.*portmates start empty -- <command>/,
    "start",
    "empty",
  );
  await context.registry.ensure(dir);
  rmSync(dir, { recursive: true });
  await fails(/shop can't be started, because its folder is gone: .*shop/, "start", "shop");
  assert.deepEqual(calls, []);
});

test("start reports a project that ended at once, and a proxy that didn't start", async (t) => {
  const { portmates, context } = setUp(t);
  context.ensureProxy = () => Promise.reject(new PortmatesError("Something broke."));
  const started = await portmates("start");
  assert.equal(started.code, 0);
  assert.match(started.out, /Started shop/);
  assert.match(started.err, /The proxy didn't start.*Something broke\.\n.*portmates open shop/s);

  context.startInBackground = () => Promise.reject(new PortmatesError("It ended at once."));
  const { code, out, err } = await portmates("start");
  assert.equal(code, 1);
  assert.doesNotMatch(out, /Started/);
  assert.equal(err, "It ended at once.\n");
});

test("start -- <command> starts that in the current folder, new projects included", async (t) => {
  const { portmates, calls, context, root, names } = setUp(t);
  const empty = folder(root, "empty");
  context.cwd = folder(empty, "web");
  writeFileSync(join(empty, "portmates.json"), "{}");
  const { code, out, err } = await portmates(
    ...["start", "--", "wrangler", "dev", "--port", "{3000}", "--help"],
  );
  assert.deepEqual([code, err], [0, ""]);
  assert.match(
    out,
    /^Started empty in the background with: wrangler dev --port \{3000\} --help, in /,
  );
  assert.ok(
    calls.includes(`startInBackground empty: wrangler dev --port {3000} --help in ${context.cwd}`),
  );
  assert.deepEqual(await names(), ["empty"]);
});

test("a given command goes with the chosen extras, and leaves the choice alone", async (t) => {
  const { portmates, calls, context, dir, root } = setUp(t);
  const { registry } = context;
  await registry.ensure(dir);
  const extras = [{ name: "dev:convex", command: ["convex", "dev"] }];
  const setup = { start: { command: ["bun", "run", "dev"], cwd: dir }, extras };
  await registry.setSetup("shop", setup);
  context.cwd = root;
  const { code, out } = await portmates("start", "shop", "--", "vite");
  assert.equal(code, 0);
  assert.ok(calls.includes(`startInBackground shop: vite in ${dir} with convex dev`));
  assert.match(out, /\nWithout a command, .* still uses the one chosen in .*: bun run dev\n$/);
  assert.deepEqual((await registry.read()).checkouts[0]?.setup, setup);
  const same = await portmates("start", "shop", "--", "bun", "run", "dev");
  assert.doesNotMatch(same.out, /Without a command/);
});

test("a given command isn't used when the project runs already", async (t) => {
  const { portmates, calls, context, dir, running } = setUp(t);
  await context.registry.ensure(dir);
  running.add("shop");
  const { code, out } = await portmates("start", "--", "vite");
  assert.equal(code, 0);
  assert.match(out, /^shop is already running, so the command you gave was not used\./);
  assert.deepEqual(calls, []);
});

test("start --wait only trusts our proxy: another program on the port isn't the project", async (t) => {
  const { portmates, context, calls, root, serve } = await setUpWait(t);
  await Promise.all([serve(0), serve(1)]);
  const other = folder(root, "other");
  Object.assign(context, {
    isOurProxy: async (port: number) => port === 3001,
    isTaken: async () => true,
    findListeners: async () => [
      { pid: 900, command: "node\x1b", address: "*", port: 3000 },
      { pid: 900, command: "node\x1b", address: "::1", port: 3000 },
    ],
    findProgram: async (pid: number) => ({ pid, command: "node", dir: other, startedAt: 1 }),
  });
  const { code, out, err } = await portmates("start", "--wait");
  assert.equal(code, 1);
  assert.equal(out, "shop is already running.\nshop is ready at http://shop.localhost:3001\n");
  assert.deepEqual(err.split("\n").slice(0, 2), [
    "shop itself runs, but not at every address.",
    "http://shop.localhost:3000 doesn't lead to it: port 3000 is in use by node? (process 900), " +
      `in ${other}, so what answers there is something else. If nobody needs that, stop it with: ` +
      "kill 900",
  ]);
  assert.match(err, /`portmates open shop` works all the same.*shop was not stopped/);
  assert.deepEqual(calls, [], "nothing is stopped or started");

  // Without --wait nobody is told that the address works.
  assert.equal((await portmates("start")).code, 0);
});

test("start --wait names the project that has the port itself, and what macOS hides", async (t) => {
  const { portmates, context, root, running, serve } = await setUpWait(t);
  await Promise.all([serve(0), serve(1)]);
  await context.registry.ensure(folder(root, "blog"));
  await context.registry.setRun("blog", { pid: 800, startedAt: Date.now() });
  running.add("blog");
  Object.assign(context, {
    isOurProxy: async (port: number) => port === 3001,
    isTaken: async () => true,
    findListeners: async () => [{ pid: 801, command: "workerd", address: "*", port: 3000 }],
    parents: async () => new Map([[801, 800]]),
  });
  const own = await portmates("start", "--wait");
  assert.equal(own.code, 1);
  assert.match(
    own.err,
    /in use by blog, whose workerd \(process 801\).*\{3000\}.*portmates stop blog/,
  );

  context.findListeners = async () => [];
  const hidden = await portmates("start", "--wait");
  assert.equal(hidden.code, 1);
  assert.match(hidden.err, /doesn't show to you.*sudo lsof -nP -iTCP:3000/);

  context.findListeners = () => Promise.reject(new PortmatesError("lsof failed."));
  const unknown = await portmates("start", "--wait");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /port 3000 is in use by another program\. lsof failed\./);
});

test("start --wait fails when the proxy didn't start, and says so once", async (t) => {
  const { portmates, context, calls, running, serve } = await setUpWait(t);
  await Promise.all([serve(0), serve(1)]);
  running.clear();
  context.startInBackground = async () => {
    running.add("shop");
  };
  context.isOurProxy = async () => false;
  let tries = 0;
  context.ensureProxy = () => {
    tries++;
    return Promise.reject(new PortmatesError("No room.\nFix that."));
  };
  const first = await portmates("start", "--wait");
  assert.equal(first.code, 1);
  assert.match(first.out, /Started shop/);
  assert.doesNotMatch(first.out, /is ready at/);
  assert.match(first.err, /^shop itself runs, but not at every address\.\n/);
  assert.equal(
    first.err.match(/3000 doesn't lead to it: Portmates' proxy didn't start/g)?.length,
    1,
  );
  assert.match(first.err, /No room\.\nFix that\./);
  assert.equal(tries, 1);

  // It ended while the project ran on, and starts now.
  let up = false;
  context.isOurProxy = async () => up;
  context.ensureProxy = async () => {
    calls.push("ensureProxy");
    up = true;
  };
  const again = await portmates("start", "--wait");
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.match(again.out, /ready at .*3000\n.*ready at .*3001\n$/);
  assert.deepEqual(calls, ["ensureProxy"], "once for both ports");
});

test("start --wait gives our proxy time, whether it is late, slow or only now gets the port", async (t) => {
  const { portmates, context, serve } = await setUpWait(t);
  await Promise.all([serve(0), serve(1)]);
  const ready = async (label: string, overrides: Partial<Context>) => {
    let asked = 0;
    Object.assign(context, {
      isOurProxy: async () => ++asked > 6,
      isTaken: async () => false,
      findListeners: async () => [],
      proxyStatus: () => null,
      ...overrides,
    });
    const { code, err } = await portmates("start", "--wait");
    assert.deepEqual([code, err], [0, ""], label);
  };
  await ready("hasn't opened the port yet", {});
  const proxy = { pid: 700, command: "node", address: "127.0.0.1" };
  await ready("too busy to answer", {
    isTaken: async () => true,
    findListeners: async ([port = 0]) => [{ ...proxy, port }],
    proxyStatus: () => ({ pid: 700, ports: [3000, 3001] }),
  });

  // One that never opens it is given up on. Time runs a thousand times as fast here.
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() * 1000);
  Object.assign(context, { isOurProxy: async () => false, isTaken: async () => false });
  const { code, err } = await portmates("start", "--wait", "--timeout", "9999");
  assert.equal(code, 1);
  assert.match(err, /proxy hasn't opened port 3000\. `portmates doctor` may say why/);
});

/** Shop runs, with a server for each of its two apps that only starts when it is asked to. */
async function setUpWait(t: TestContext, background = true) {
  const tools = setUp(t);
  const { context, dir, running } = tools;
  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  await context.registry.ensure(dir);
  const [shop] = (await useOwnPorts()) as [Checkout];
  await context.registry.setRun("shop", { pid: process.pid, startedAt: Date.now(), background });
  running.add("shop");
  context.isOurProxy = async () => true;
  const serve = async (index: number) => {
    const server = createServer((socket) => socket.destroy());
    server.listen(privatePort(shop, index), "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
  };
  return { ...tools, serve };
}

test("start --wait says where each app is, once all of them answer", async (t) => {
  const { portmates, context, calls, running, serve } = await setUpWait(t);
  running.clear();
  context.startInBackground = async () => {
    running.add("shop");
  };
  let done = false;
  let looks = 0;
  const { isRunning } = context;
  context.isRunning = (checkout) => {
    looks++;
    return isRunning(checkout);
  };
  const waiting = portmates("start", "--wait").finally(() => {
    done = true;
  });
  await serve(0);
  const seen = looks;
  while (looks < seen + 3) await setImmediate();
  assert.equal(done, false, "one app isn't there yet");
  await serve(1);
  const { code, out, err } = await waiting;
  assert.deepEqual([code, err], [0, ""]);
  const ready =
    "shop is ready at http://shop.localhost:3000\nshop is ready at http://shop.localhost:3001\n";
  assert.match(out, /^There is no earlier run/);
  assert.ok(out.endsWith(ready), out);

  // It runs already, so there is only the waiting.
  calls.length = 0;
  const again = await portmates("start", "shop", "--wait");
  assert.deepEqual(again, { code: 0, out: `shop is already running.\n${ready}`, err: "" });
  assert.deepEqual(calls, []);
});

test("start --wait fails with the last output when it ends, or takes too long", async (t) => {
  const { portmates, context, running, calls } = await setUpWait(t);
  context.readOutput = async () => "one\n\x1b[31mtwo\x1b[0m\r\n\nthree\nfour\n";
  const late = await portmates("start", "--wait", "--timeout", "0.05");
  assert.equal(late.code, 1);
  assert.match(late.err, /after 0\.05 seconds\. It was not stopped\.\n.*:\ntwo\nthree\nfour\n$/);
  assert.deepEqual(calls, []);

  running.clear();
  const ended = await portmates("start", "--wait");
  assert.equal(ended.code, 1);
  assert.match(ended.err, /^shop ended before it was ready\.\n.*:\ntwo\nthree\nfour\n$/);
});

test("start --wait ends as soon as the project answers on another port", async (t) => {
  const { portmates, context, dir, serve } = await setUpWait(t);
  context.readOutput = () => assert.fail("the output says the same");
  const { registry } = context;
  await serve(0);
  await registry.noteRun("shop", process.pid, { elsewhere: [4321] });
  const { code, out, err } = await portmates("start", "--wait");
  assert.deepEqual([code, out], [1, "shop is already running.\n"]);
  assert.deepEqual(err.split("\n"), [
    "shop doesn't answer on port 3001, where Portmates expects it, but it does on 4321.",
    `If that is where it always runs, this has to be in ${join(dir, "portmates.json")}:`,
    '{ "apps": { "web": { "port": 3000 }, "admin": { "port": 4321 } } }',
    "shop was not stopped. With that in place, run `portmates stop shop` and start it again.",
    "",
  ]);

  // Once everything answers, what was noted before doesn't matter.
  await serve(1);
  assert.equal((await portmates("start", "--wait")).code, 0);
});

test("start says when the project also runs outside Portmates, and how to stop that", async (t) => {
  const { portmates, context, calls, dir, root, running } = setUp(t);
  const found: Listener = { pid: 900, command: "node", address: "*", port: 3000 };
  let from = dir;
  let startedAt = 1;
  Object.assign(context, {
    isTaken: async () => true,
    findListeners: async () => [found],
    findProgram: async (pid: number) => ({ pid, command: "node\x1b", dir: from, startedAt }),
  });
  const outside =
    /^shop also runs outside Portmates: node\? \(process 900\).*has port 3000\..*Stop it with: kill 900\n$/;
  const first = await portmates("start");
  assert.equal(first.code, 0);
  assert.match(first.err, outside);
  assert.ok(
    calls.some((call) => call.startsWith("startInBackground shop")),
    "it still starts",
  );
  assert.ok(!calls.some((call) => call.startsWith("stopProgram")));

  const { startInBackground } = context;
  context.startInBackground = () => Promise.reject(new PortmatesError("It ended at once."));
  const failed = await portmates("start");
  assert.equal(failed.code, 1);
  assert.match(failed.err.replace("It ended at once.\n", ""), outside);
  context.startInBackground = startInBackground;

  startedAt = Date.now();
  assert.equal((await portmates("start")).err, "", "what is only starting now is its own");
  startedAt = 1;
  from = root;
  assert.equal((await portmates("start")).err, "", "somebody else's");
  from = dir;
  running.add("shop");
  await context.registry.setRun("shop", { pid: process.pid, startedAt: Date.now() });
  const already = await portmates("start");
  assert.deepEqual([already.code, already.out], [0, "shop is already running.\n"]);
  assert.match(already.err, outside);

  context.findListeners = () => Promise.reject(new PortmatesError("lsof failed"));
  assert.deepEqual(await portmates("start"), { code: 0, out: already.out, err: "" });
});

test("start refuses a port in braces that it couldn't fill in", async (t) => {
  const { portmates, calls, context, dir, names } = setUp(t);
  const command = ["--", "bun", "cli.ts", "--port", "{4519}"];
  const unknown = await portmates("start", "--wait", ...command);
  assert.deepEqual([unknown.code, unknown.out], [1, ""]);
  assert.match(unknown.err, /^shop wasn't started\. Its command has \{4519\}, but .* port 3000/);
  assert.match(unknown.err, /\nportmates setup --port 4519\n/);
  assert.deepEqual([calls, await names()], [[], []], "nothing was started or registered");

  await portmates("setup", "--port", "4519");
  assert.equal((await portmates("start", ...command)).code, 0);
  assert.ok(calls.includes(`startInBackground shop: bun cli.ts --port {4519} in ${dir}`));

  // The remembered one too, when the port was changed since.
  const start = { command: command.slice(1), cwd: dir };
  await context.registry.setRun("shop", { pid: process.pid, startedAt: Date.now(), start });
  await context.registry.setRun("shop", null);
  await portmates("setup", "--port", "4520");
  const stale = await portmates("start", "shop");
  assert.equal(stale.code, 1);
  assert.match(
    stale.err,
    /its port is 4520, .*write \{4520\}.*\nportmates setup shop --port 4519\n$/s,
  );

  // Braces that can mean something else are the program's own affair.
  assert.equal((await portmates("start", "--", "grep", "x{4519}")).code, 0);
});

test("start --wait doesn't quote old output for a run in a terminal", async (t) => {
  const { portmates, context } = await setUpWait(t, false);
  context.readOutput = () => assert.fail("read");
  const { code, err } = await portmates("start", "--wait", "--timeout", "0.05");
  assert.deepEqual([code, err.includes("still doesn't answer")], [1, true]);
});

test("a worktree starts as its main checkout does, and says so", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  const { portmates, context, calls } = fake(tree);
  await context.registry.ensure(main);
  const extras = [{ name: "dev:convex", command: ["convex", "dev"] }];
  await context.registry.setSetup("shop", { start: { command: ["vite"], cwd: main }, extras });
  const { code, out } = await portmates("start");
  assert.equal(code, 0);
  assert.match(out, /^There is no earlier run of shop-fix .*main checkout is started: vite\n/);
  assert.ok(calls.includes(`startInBackground shop-fix: vite in ${tree}`), "without its extras");
});

test("output prints what there is, for a name or the current folder", async (t) => {
  const { portmates, context, dir, names, running } = setUp(t);
  const unknown = await portmates("output");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /hasn't been started yet/);
  assert.deepEqual(await names(), []);

  await context.registry.ensure(dir);
  const none = await portmates("output");
  assert.deepEqual([none.code, none.out], [0, ""]);
  assert.match(none.err, /There is no output of shop/);

  context.readOutput = async (name) => `${name}\n\x1b[1mready\n`;
  const some = { code: 0, out: "shop\n\x1b[1mready\n", err: "" };
  assert.deepEqual(await portmates("output"), some);
  assert.deepEqual(await portmates("output", "shop"), some);
  assert.equal((await portmates("output", "nope")).code, 1);

  running.add("shop");
  const run = { pid: process.pid, startedAt: Date.now() };
  await context.registry.setRun("shop", { ...run, background: true });
  assert.deepEqual(await portmates("output"), some);
  await context.registry.setRun("shop", run);
  const terminal = await portmates("output");
  assert.deepEqual([terminal.code, terminal.out], [0, ""]);
  assert.match(terminal.err, /shop runs in a terminal/);
});

test("commands are shown as they would be typed", () => {
  assert.equal(asTyped(["bun", "run", "dev:web"]), "bun run dev:web");
  assert.equal(asTyped(["x", "--port", "{3000}", ""]), "x --port {3000} ''");
  assert.equal(asTyped(["a b", "$HOME", "it's\x1b[2J"]), "'a b' '$HOME' 'it'\\''s?[2J'");
});
