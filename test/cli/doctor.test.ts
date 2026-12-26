import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { type Checkout, type Listener, PortmatesError } from "../../src/types.ts";
import { folder, tempFolder } from "../registry/helpers.ts";
import { fake, privatePort } from "./fakes.ts";

const at = (port: number, pid: number, address = "127.0.0.1", command = "node"): Listener => ({
  pid,
  command,
  address,
  port,
});

/** Two projects. shop runs as process 100, whose server is 102, started through 101. */
async function setUp(t: TestContext) {
  const root = tempFolder(t);
  const tools = fake(root, {
    parents: async () =>
      new Map([
        [100, 1],
        [101, 100],
        [102, 101],
        [900, 1],
      ]),
  });
  const { registry } = tools.context;
  const shop = await registry.ensure(folder(root, "shop"));
  const blog = await registry.ensure(folder(root, "blog"));
  // Only the fake isRunning decides what runs, so the pid needn't exist.
  await registry.setRun("shop", { pid: 100, startedAt: 1 });
  tools.running.add("shop");
  const doctor = async (...listeners: Listener[]) => {
    tools.listeners.splice(0, Number.POSITIVE_INFINITY, ...listeners);
    const { code, out, err } = await tools.portmates("doctor");
    assert.equal(err, "");
    return { code, out };
  };
  return { ...tools, root, shop, blog, doctor };
}

const healthy = (shop: Checkout) => [
  at(privatePort(shop), 102),
  at(3000, 900),
  at(3000, 900, "::1"),
];

test("nothing to report", async (t) => {
  const { doctor, context, shop, calls } = await setUp(t);
  context.isOurProxy = async () => true;
  const before = await context.registry.read();
  assert.deepEqual(await doctor(...healthy(shop)), { code: 0, out: "No problems found.\n" });
  assert.deepEqual(await doctor(), { code: 0, out: "No problems found.\n" });
  assert.deepEqual(calls, []);
  assert.deepEqual(await context.registry.read(), before);
});

test("a proxy of another build is mentioned, but is no problem", async (t) => {
  const { doctor, context } = await setUp(t);
  context.otherProxy = () => ({ pid: 700, version: null, older: true });
  const old = await doctor();
  assert.equal(old.code, 0);
  assert.match(
    old.out,
    /^No problems found\.\n\nThe proxy of an older Portmates is still running \(process 700\)\. The next project you start replaces it\./,
  );
  context.otherProxy = () => ({ pid: 700, version: "1.0.0", older: true });
  assert.match((await doctor()).out, /an older Portmates 1\.0\.0 is still running/);
  context.otherProxy = () => ({ pid: 700, version: "2.0.0", older: false });
  const newer = await doctor();
  assert.equal(newer.code, 0);
  assert.match(
    newer.out,
    /another Portmates 2\.0\.0 is running \(process 700\), and this is 1\.2\.3/,
  );
  assert.match(newer.out, /which -a portmates/);
  context.otherProxy = () => null;
  assert.equal((await doctor()).out, "No problems found.\n");
});

test("port 3000 is checked before anything is registered", async (t) => {
  const { portmates, listeners } = fake(tempFolder(t));
  assert.equal((await portmates("doctor")).code, 0);
  listeners.push(at(3000, 900, "*", "ruby"));
  const { code, out } = await portmates("doctor");
  assert.equal(code, 1);
  assert.match(out, /Port 3000 is held by ruby \(process 900\)/);
});

test("no browser for windows: gives the lookup's own reason, on one line", async (t) => {
  const { doctor, context } = await setUp(t);
  context.findBrowser = () => Promise.reject(new PortmatesError("No Chrome.\nInstall it."));
  const { code, out } = await doctor();
  assert.equal(code, 1);
  assert.equal(out, "- Project windows can't open. No Chrome. Install it.\n\n1 problem found.\n");
});

test("the browser that made one project's profile is gone", async (t) => {
  const { doctor, context } = await setUp(t);
  const { findBrowser } = context;
  context.findBrowser = (project) =>
    project === "blog" ? Promise.reject(new PortmatesError("blog's is gone.")) : findBrowser();
  assert.deepEqual(await doctor(), { code: 1, out: "- blog's is gone.\n\n1 problem found.\n" });
});

test("a public port held by something else, alone or beside our proxy", async (t) => {
  const { doctor, context, shop } = await setUp(t);
  const alone = await doctor(at(3000, 900, "*", "ruby"), at(3000, 901, "::1", "nginx"));
  assert.equal(alone.code, 1);
  assert.match(alone.out, /Port 3000 is held by ruby \(process 900\) and nginx \(process 901\)/);

  context.isOurProxy = async () => true;
  const everywhere = await doctor(...healthy(shop), at(3000, 901, "*", "ruby"));
  assert.match(everywhere.out, /held by ruby \(process 901\)/);
  assert.match(everywhere.out, /\n1 problem found/);
  const shared = await doctor(at(3000, 900), at(3000, 901, "::1", "ruby"));
  assert.match(shared.out, /shared by node \(process 900\) and ruby \(process 901\)/);
});

test("a port that only stopped projects want is a note, whoever holds it", async (t) => {
  const { doctor, context, running } = await setUp(t);
  running.clear();
  const { code, out } = await doctor(at(3000, 900, "*", "ruby"));
  assert.equal(code, 0);
  assert.match(
    out,
    /^No problems found\.\n\nPort 3000 is held by ruby \(process 900\)\. That is fine for now: only stopped projects use the port\. Stop that program before you start one of them\.\n$/,
  );
  context.isTaken = async () => true;
  const hidden = await doctor();
  assert.equal(hidden.code, 0);
  assert.match(hidden.out, /Port 3000 is held by a program of another user\. That is fine/);
});

test("ports that the proxy keeps for stopped projects are mentioned", async (t) => {
  const { doctor, context, running } = await setUp(t);
  context.isOurProxy = async () => true;
  running.clear();
  const { code, out } = await doctor(at(3000, 900), at(3000, 900, "::1"));
  assert.equal(code, 0);
  assert.match(out, /^No problems found\.\n\nPortmates also listens on localhost:3000, so that/);
  assert.match(out, /run `portmates stop --all`, which gives the ports back\.\n$/);
  // A second server beside it takes visitors away from it, whoever runs.
  assert.equal((await doctor(at(3000, 900), at(3000, 901, "*", "ruby"))).code, 1);
});

test("a running project's server on the public port", async (t) => {
  const { doctor } = await setUp(t);
  const { code, out } = await doctor(at(3000, 102, "*", "workerd"));
  assert.equal(code, 1);
  assert.match(out, /shop: workerd \(process 102\) listens on port 3000 itself.*--port \{3000\}/);
  assert.match(out, /\n1 problem found/);
});

test("a running project's server open to every interface", async (t) => {
  const { doctor, shop } = await setUp(t);
  const { code, out } = await doctor(at(privatePort(shop), 102, "*"));
  assert.equal(code, 1);
  assert.match(out, /shop: node \(process 102\) listens on every network interface/);
});

test("a private port taken by a leftover or by another project", async (t) => {
  const { doctor, blog, running } = await setUp(t);
  const leftover = await doctor(at(privatePort(blog), 900));
  assert.match(leftover.out, /blog isn't running, but node \(process 900\)/);
  running.add("blog");
  const other = await doctor(at(privatePort(blog), 102));
  assert.match(other.out, /shop: node \(process 102\).*which belongs to blog/);
});

test("a public port held by something lsof doesn't show", async (t) => {
  const { doctor, context } = await setUp(t);
  context.isTaken = async (port) => port === 3000;
  const { code, out } = await doctor();
  assert.equal(code, 1);
  assert.match(out, /Port 3000 is held by a program that macOS doesn't show.*another user/);
  assert.match(out, /sudo lsof -nP -iTCP:3000 -sTCP:LISTEN/);
  assert.match(out, /\n1 problem found/);

  context.isOurProxy = async () => true;
  assert.equal((await doctor()).code, 0, "our proxy, which had only just started");
  context.isOurProxy = async () => false;

  const { findListeners } = context;
  let looks = 0;
  context.findListeners = async (ports) => (looks++ === 0 ? [] : findListeners(ports));
  const late = await doctor(at(3000, 900, "*", "ruby"));
  assert.match(late.out, /Port 3000 is held by ruby/);
  assert.doesNotMatch(late.out, /doesn't show/);
});

test("a folder that is gone", async (t) => {
  const { doctor, blog, context } = await setUp(t);
  rmSync(blog.dir, { recursive: true });
  const { code, out } = await doctor();
  assert.equal(code, 1);
  assert.match(out, /blog: its folder is gone.*portmates forget blog/);
  assert.equal((await context.registry.read()).checkouts.length, 2);
});

test("several folders that are gone are one problem", async (t) => {
  const { doctor, blog, shop, root, context, running } = await setUp(t);
  const docs = await context.registry.ensure(folder(root, "docs"));
  for (const { dir } of [blog, docs]) rmSync(dir, { recursive: true });
  assert.deepEqual(await doctor(), {
    code: 1,
    out:
      "- The folders of 2 projects are gone: blog and docs. If that is for good, run " +
      "`portmates forget --gone`. It shows the folders and asks first.\n\n1 problem found.\n",
  });

  rmSync(shop.dir, { recursive: true });
  assert.match(
    (await doctor()).out,
    /of 3 projects are gone: .*asks first\. It leaves out shop, which still runs: stop it first\.\n\n1 problem found/,
  );
  running.add("docs");
  assert.match((await doctor()).out, /leaves out shop and docs, which still run: stop them first/);
});

test("a failed port check doesn't hide the other results", async (t) => {
  const { doctor, blog, context } = await setUp(t);
  rmSync(blog.dir, { recursive: true });
  context.findListeners = () => Promise.reject(new Error("no lsof"));
  const { out } = await doctor();
  assert.match(out, /could not be checked: no lsof\n.*folder is gone.*\n\n2 problems found/s);
});
