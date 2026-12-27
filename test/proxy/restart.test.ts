// What an address answers while its project restarts.
import assert from "node:assert/strict";
import { once } from "node:events";
import * as http from "node:http";
import { connect } from "node:net";
import { describe, it, type TestContext } from "node:test";
import type { Limits } from "../../src/proxy/restarts.ts";
import type { Checkout, Restart } from "../../src/types.ts";
import { type App, ask, askRaw, freePort, startApp, startProxy, until } from "./helpers.ts";

const PAGE = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

/** shop runs, and can be taken away and brought back as a restart does it. */
async function setUp(t: TestContext, limits: Limits = {}, more: Partial<Checkout> = {}) {
  const app = await startApp(t);
  const setup = await startProxy(t, {}, limits);
  const port = await freePort();
  const shop = setup.add("shop", app.port, {
    ports: [{ app: "web", publicPort: port, privatePort: app.port }],
    ...more,
  });
  await setup.proxy.sync();
  const start = { command: ["bun", "run", "dev"], cwd: "/projects/shop" };
  const restart: Restart = {
    ...{ id: "r1", pid: process.pid, at: Date.now(), start, background: true },
  };
  const host = `shop.localhost:${port}`;
  return {
    ...setup,
    ...{ app, shop, port, host, restart },
    ask: (path: string, options = {}) => ask(port, path, { host, ...options }),
    /** The old run has ended, and the new one isn't there. */
    async stop() {
      await app.stop();
      Object.assign(shop, { run: null, restart });
      await setup.proxy.sync();
    },
    /** It comes back with a new server. */
    async back(): Promise<App> {
      const next = await startApp(t);
      shop.ports = [{ app: "web", publicPort: port, privatePort: next.port }];
      shop.run = { pid: process.pid, startedAt: Date.now(), restart: restart.id };
      return next;
    },
    waits: (count = 1) => until(`${count} wait`, () => setup.proxy.waiting === count),
  };
}

describe("while a project restarts", { concurrency: true }, () => {
  it("a page that is opened says so, and hides what comes after the path", async (t) => {
    const { stop, back, ask, log } = await setUp(t);
    await stop();
    const page = await ask("/items?code=secret-7", { headers: PAGE });
    assert.equal(page.status, 503);
    assert.match(page.body, /<h1>shop is restarting<\/h1>/);
    assert.match(page.body, /It was stopped \d+ seconds? ago to start again\. This page opens the/);
    assert.match(page.body, /bun run dev/);
    assert.match(page.body, /shop\.localhost:\d+\/items\?…/);
    assert.match(page.body, /portmates output shop/);
    assert.doesNotMatch(page.body, /secret-7/);
    assert.match(String(page.headers.refresh ?? page.body), /2/);
    assert.equal(page.headers["cache-control"], "no-store");

    const next = await back();
    const opened = await ask("/items?code=secret-7", { headers: PAGE });
    assert.deepEqual([opened.status, opened.body], [200, "ok"]);
    assert.equal(next.requests[0]?.url, "/items?code=secret-7");
    assert.doesNotMatch(log.join("\n"), /secret-7|items/);
  });

  it("other requests wait, and arrive whole at the new server", async (t) => {
    const { stop, back, ask, waits, log } = await setUp(t);
    await stop();
    const big = "x".repeat(3_000_000);
    const replies = [
      ask("/api/a?token=secret-1"),
      ask("/api/b", { method: "POST", body: "secret-2" }),
      ask("/api/c", { method: "PUT", body: big }),
      ask("/style.css", { headers: { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "style" } }),
      ask("/form", { method: "POST", headers: PAGE, body: "name=secret-3" }),
    ];
    await waits(replies.length);
    const next = await back();
    for (const { status, body } of await Promise.all(replies)) {
      assert.deepEqual([status, body], [200, "ok"]);
    }
    const got = Object.fromEntries(next.requests.map(({ url, body }) => [url, body]));
    assert.deepEqual(got, {
      "/api/a?token=secret-1": "",
      "/api/b": "secret-2",
      "/api/c": big,
      "/style.css": "",
      "/form": "name=secret-3",
    });
    await waits(0);
    assert.doesNotMatch(log.join("\n"), /secret/);
  });

  it("a server that only takes a moment longer than its run is waited for too", async (t) => {
    const { stop, shop, port, ask, waits } = await setUp(t);
    await stop();
    const later = await freePort();
    shop.ports = [{ app: "web", publicPort: port, privatePort: later }];
    shop.run = { pid: process.pid, startedAt: Date.now(), restart: "r1" };
    assert.match((await ask("/", { headers: PAGE })).body, /shop is restarting/);
    const reply = ask("/api");
    await waits();
    const server = http.createServer((_, res) => res.end("up")).listen(later, "127.0.0.1");
    t.after(() => server.close());
    assert.equal((await reply).body, "up");
  });

  it("says that it installs its packages while the new run does that", async (t) => {
    const { stop, shop, port, ask, restart } = await setUp(t);
    await stop();
    const command = ["bun", "install", "--frozen-lockfile"];
    const startedAt = Date.now();
    const install = { command, dir: "/projects/shop", startedAt, next: restart.start };
    shop.run = { pid: process.pid, startedAt, restart: "r1", background: true, install };
    shop.ports = [{ app: "web", publicPort: port, privatePort: await freePort() }];
    const { status, body } = await ask("/items?code=secret-7", { headers: PAGE });
    assert.equal(status, 503);
    assert.match(body, /<h1>shop is installing its packages<\/h1>/);
    assert.match(body, /bun install --frozen-lockfile/);
    assert.match(body, /bun run dev/);
    assert.doesNotMatch(body, /secret-7/);
  });

  it("after the time limit, and over the limit of how many, there is a short 503", async (t) => {
    const { stop, ask, waits } = await setUp(t, { waitMs: 300, maxWaiting: 2 });
    await stop();
    const waiting = [ask("/a"), ask("/b", { method: "POST", body: "hello" })];
    await waits(2);
    const refused = await ask("/c");
    assert.equal(refused.status, 503);
    assert.equal(refused.body.trim(), "shop is restarting. Try again in a moment.");
    assert.equal(refused.headers["retry-after"], "2");
    await waits(2);
    for (const { status, body } of await Promise.all(waiting)) {
      assert.deepEqual([status, body], [503, refused.body]);
    }
    await waits(0);
  });

  it("the body of a waiting request isn't read", async (t) => {
    const { stop, waits, port, host } = await setUp(t);
    await stop();
    const socket = connect(port, "127.0.0.1");
    t.after(() => socket.destroy());
    socket.on("error", () => {});
    const length = 50_000_000;
    socket.write(`POST /up HTTP/1.1\r\nHost: ${host}\r\nContent-Length: ${length}\r\n\r\n`);
    await waits();
    // Whoever reads it takes all of this at once. What isn't read stops at the buffers.
    let sent = 0;
    const chunk = Buffer.alloc(1_000_000);
    while (sent < length && socket.write(chunk)) sent += chunk.length;
    for (let quiet = 0; quiet < 20 && sent < length; quiet++) {
      const drained = await Promise.race([
        once(socket, "drain").then(() => true),
        new Promise<false>((resolve) => setTimeout(resolve, 10, false)),
      ]);
      if (!drained) continue;
      quiet = 0;
      sent += chunk.length;
      socket.write(chunk);
    }
    assert.ok(sent < length / 2, `${sent} bytes were taken`);
  });

  it("a client that hangs up is let go", async (t) => {
    const { stop, back, waits, port, host } = await setUp(t);
    await stop();
    const req = http.get({ port, host: "127.0.0.1", path: "/gone", headers: { Host: host } });
    req.on("error", () => {});
    await waits();
    req.destroy();
    await waits(0);
    const next = await back();
    assert.deepEqual(next.requests, []);
  });

  it("a WebSocket is refused at once", async (t) => {
    const { stop, port, host } = await setUp(t);
    await stop();
    const reply = await askRaw(
      port,
      `GET /hmr HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
    );
    assert.match(reply, /^HTTP\/1\.1 503 /);
    assert.match(reply, /shop is restarting/);
  });

  it("plain localhost still leads to it", async (t) => {
    const { stop, back, waits, port, registry } = await setUp(t);
    registry.state.plainLocalhost = [{ port, name: "shop" }];
    await stop();
    const plain = `localhost:${port}`;
    const page = await ask(port, "/", { host: plain, headers: PAGE });
    assert.match(page.body, /<h1>shop is restarting<\/h1>/);
    const form = {
      "content-type": "application/x-www-form-urlencoded",
      origin: `http://${plain}`,
    };
    const reply = ask(port, "/save", { host: plain, method: "POST", headers: form, body: "a=1" });
    await waits();
    const next = await back();
    assert.equal((await reply).body, "ok");
    assert.equal(next.requests[0]?.body, "a=1");
  });

  it("no request starts, prolongs or ends one, and its ports stay", async (t) => {
    const { stop, ask, tools, proxy, port, shop, registry } = await setUp(t, { waitMs: 100 });
    await stop();
    await proxy.sync();
    assert.deepEqual(proxy.ports, [port], "it was the only one");
    const before = structuredClone(registry.state);
    for (const options of [{ headers: PAGE }, { method: "POST", body: "x" }, {}]) {
      assert.equal((await ask("/", options)).status, 503);
    }
    assert.deepEqual(registry.state, before);
    assert.deepEqual(tools.launched, []);
    assert.equal(shop.run, null);
  });
});

describe("when a restart is over without the project", { concurrency: true }, () => {
  it("the page says that it didn’t start, and keeps the port", async (t) => {
    // Ports are only kept for a folder that is there.
    const dir = import.meta.dirname;
    const { stop, shop, proxy, ask, port, restart } = await setUp(t, {}, { dir });
    await stop();
    const start = restart.start;
    const startedAt = restart.at + 100;
    const lastRun = { ...start, startedAt, endedAt: startedAt + 700, background: true };
    Object.assign(shop, { lastRun: { ...lastRun, failed: true } });
    await proxy.sync();
    assert.deepEqual(proxy.ports, [port]);
    assert.ok(proxy.isWaiting);
    const page = await ask("/", { headers: PAGE });
    assert.match(page.body, /<h1>shop didn’t start<\/h1>/);
    assert.match(page.body, /Try again/);
  });

  it("the page says so when its packages couldn’t be installed", async (t) => {
    const { stop, shop, proxy, ask, restart } = await setUp(t, {}, { dir: import.meta.dirname });
    await stop();
    const startedAt = restart.at + 100;
    const lastRun = { ...restart.start, startedAt, endedAt: startedAt + 700, background: true };
    const installed = { dir: import.meta.dirname, at: startedAt + 50 };
    Object.assign(shop, { lastRun: { ...lastRun, failed: true }, installed });
    await proxy.sync();
    const page = await ask("/", { headers: PAGE });
    assert.match(page.body, /<h1>shop didn’t start<\/h1>/);
    assert.match(page.body, /Its packages couldn’t be installed\./);
  });

  it("waiting requests end when it is stopped or cut off meanwhile", async (t) => {
    const { stop, shop, ask, waits } = await setUp(t);
    await stop();
    const replies = [ask("/a"), ask("/b", { method: "POST", body: "x" })];
    await waits(2);
    delete shop.restart;
    for (const { status, body } of await Promise.all(replies)) {
      assert.equal(status, 503);
      assert.doesNotMatch(body, /restarting/);
    }
    await waits(0);
  });
});
