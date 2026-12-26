import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import * as http from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { type TestContext, test } from "node:test";
import { type App, ask, askRaw, startApp, startProxy, track, until } from "./helpers.ts";

/** Starts a request and returns once its headers are in. */
async function open(port: number, host: string, path = "/") {
  const req = http.request({
    host: "127.0.0.1",
    port,
    path,
    headers: { Host: host },
    agent: false,
  });
  req.on("error", () => {});
  req.end();
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  return { req, res };
}

test("replies stream: headers and chunks arrive as they are sent", async (t) => {
  let reply: http.ServerResponse | undefined;
  const app = await startApp(t, (_req, res) => {
    reply = res;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.flushHeaders();
  });
  const { port } = await startProxy(t, { bakery: app });
  // Each step only happens because the one before it got through on its own.
  const { res } = await open(port, `bakery.localhost:${port}`);
  for (const part of ["one", "two"]) {
    reply?.write(part);
    const [chunk] = await once(res, "data");
    assert.equal(String(chunk), part);
  }
  reply?.end();
  await once(res, "end");
});

test("uploads stream, whole and unchanged", async (t) => {
  const app = await startApp(t, async (req, res) => {
    const hash = createHash("sha256");
    for await (const chunk of req) {
      hash.update(chunk);
      if (!res.headersSent) res.write("started ");
    }
    res.end(hash.digest("hex"));
  });
  const { port } = await startProxy(t, { bakery: app });
  const [first, second] = [randomBytes(100_000), randomBytes(2_000_000)];
  const req = http.request({
    host: "127.0.0.1",
    port,
    method: "PUT",
    agent: false,
    headers: { Host: `bakery.localhost:${port}` },
  });
  req.write(first);
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  let body = "";
  res.on("data", (chunk) => {
    body += chunk;
  });
  req.end(second);
  await once(res, "end");
  const expected = createHash("sha256").update(first).update(second).digest("hex");
  assert.equal(body, `started ${expected}`);
  assert.equal(app.requests[0]?.headers["transfer-encoding"], "chunked");
});

test("requests are framed as they came", async (t) => {
  const app = await startApp(t);
  const { port } = await startProxy(t, { bakery: app });
  const host = `bakery.localhost:${port}`;
  await ask(port, "/", { host, method: "DELETE", body: "gone", headers: { "Content-Length": 4 } });
  await ask(port, "/", {
    host,
    method: "DELETE",
    body: "gone",
    headers: { "Transfer-Encoding": "chunked" },
  });
  await ask(port, "/", { host, method: "POST", headers: { "Content-Length": 0 } });
  await askRaw(port, `POST / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  const seen = app.requests.map(({ headers, body }) => [
    headers["content-length"],
    headers["transfer-encoding"],
    body,
  ]);
  assert.deepEqual(seen, [
    ["4", undefined, "gone"],
    [undefined, "chunked", "gone"],
    ["0", undefined, ""],
    ["0", undefined, ""],
  ]);
});

test("reply headers survive: repeats, status text, and no hop-by-hop ones", async (t) => {
  const app = await startApp(t, (_req, res) => {
    res.sendDate = false;
    res.writeHead(418, "Short And Stout", [
      ["Set-Cookie", "a=1; Path=/"],
      ["Set-Cookie", "b=2"],
      ["Connection", "X-Gone"],
      ["X-Gone", "1"],
      ["Proxy-Authenticate", "Basic"],
      ["X-Kept", "caf\u00e9"],
    ] as unknown as http.OutgoingHttpHeaders);
    res.end("teapot");
  });
  const { port } = await startProxy(t, { bakery: app });
  const request = `GET / HTTP/1.1\r\nHost: bakery.localhost:${port}\r\nConnection: close\r\n\r\n`;
  const reply = await askRaw(port, request);
  assert.match(reply, /^HTTP\/1.1 418 Short And Stout\r\n/);
  assert.match(reply, /Set-Cookie: a=1; Path=\/\r\nSet-Cookie: b=2\r\n/);
  const kept = /X-Kept: caf.+/;
  const direct = openSocket(t, app.port, request);
  await until("the app replied", () => direct.got.text.includes("teapot"));
  assert.equal(kept.exec(reply)?.[0], kept.exec(direct.got.text)?.[0]);
  assert.doesNotMatch(reply, /X-Gone|Proxy-Authenticate|Date:/i);
});

test("large cookies get through", async (t) => {
  const app = await startApp(t);
  // The app itself must allow them, as `next dev` and others do.
  app.server.on("clientError", (_error, socket) => socket.destroy());
  const { port } = await startProxy(t, { bakery: app });
  const cookie = `a=${"x".repeat(15_000)}`;
  await ask(port, "/", { host: `bakery.localhost:${port}`, headers: { Cookie: cookie } });
  assert.equal(app.requests[0]?.headers.cookie, cookie);
});

test("a browser that leaves takes its request to the project with it", async (t) => {
  const app = await startApp(t, (_req, res) => {
    res.writeHead(200).write("forever");
  });
  const { port } = await startProxy(t, { bakery: app });
  const { req } = await open(port, `bakery.localhost:${port}`);
  assert.equal(app.sockets.size, 1);
  req.destroy();
  await until("the project's side is closed", () => app.sockets.size === 0);
});

test("a browser that leaves before any reply does too", async (t) => {
  const app = await startApp(t, () => {});
  const { port } = await startProxy(t, { bakery: app });
  const socket = connect(port, "127.0.0.1");
  socket.write(`POST / HTTP/1.1\r\nHost: bakery.localhost:${port}\r\nContent-Length: 9\r\n\r\nabc`);
  await until("the request arrived", () => app.requests.length === 1);
  socket.destroy();
  await until("the project's side is closed", () => app.sockets.size === 0);
});

test("a server that dies mid-reply cuts the browser's reply short too", async (t) => {
  const app = await startApp(t, (_req, res) => {
    res.writeHead(200).write("half");
  });
  const { port } = await startProxy(t, { bakery: app });
  const { res } = await open(port, `bakery.localhost:${port}`);
  const failed = once(res, "error");
  for (const socket of app.sockets) socket.destroy();
  await failed;
  assert.equal(res.complete, false);
});

test("a server that hangs up without a reply gets a page, also during an upload", async (t) => {
  const app = await startApp(t, (req) => req.socket.destroy());
  const { port } = await startProxy(t, { bakery: app });
  const host = `bakery.localhost:${port}`;
  const get = await ask(port, "/", { host });
  assert.equal(get.status, 502);
  assert.match(get.body, /bakery closed the connection/);
  // What the server left unread is skipped, so the connection stays in step.
  const upload = `POST / HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 3000000\r\n\r\n${"x".repeat(3_000_000)}`;
  const next = `GET /health HTTP/1.1\r\nHost: portmates.localhost:${port}\r\nConnection: close\r\n\r\n`;
  const replies = await askRaw(port, upload + next);
  assert.deepEqual(replies.match(/^HTTP\/1.1 \d+/gm), ["HTTP/1.1 502", "HTTP/1.1 200"]);
});

test("a kept connection that closed is replaced without the browser noticing", async (t) => {
  const app = await startApp(t);
  const { port } = await startProxy(t, { bakery: app });
  const host = `bakery.localhost:${port}`;
  await ask(port, "/", { host });
  assert.equal(app.sockets.size, 1, "GET keeps its connection");
  // Closed on the next request, as when both ends act at the same moment.
  for (const socket of app.sockets) {
    socket.removeAllListeners("data");
    socket.on("data", () => socket.destroy());
  }
  app.server.keepAliveTimeout = 0;
  assert.equal((await ask(port, "/", { host })).body, "ok");
  await ask(port, "/", { host, method: "POST", body: "x" });
  assert.equal(app.requests.at(-1)?.headers.connection, "close", "POST doesn't take the risk");
});

/** Accepts every handshake and then echoes bytes; enough of a WebSocket for a proxy. */
async function startEcho(t: TestContext): Promise<App> {
  const app = await startApp(t);
  app.server.on("upgrade", (req, socket: Socket, head: Buffer) => {
    app.requests.push({ method: "WS", url: req.url ?? "", headers: req.headers, body: "" });
    app.sockets.add(socket);
    socket.on("error", () => {});
    if (req.url === "/refuse") {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\n\r\nno");
      return;
    }
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\nhello `,
    );
    if (head.length > 0) socket.write(head);
    socket.pipe(socket);
  });
  return app;
}

const handshake = (host: string, path = "/ws", more = ""): string =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${more}\r\n`;

function openSocket(t: TestContext, port: number, bytes: string) {
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  const got = { text: "", closed: false };
  socket.on("data", (chunk) => {
    got.text += chunk.toString("latin1");
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    got.closed = true;
  });
  socket.write(bytes);
  return { socket, got };
}

test("WebSockets pass through both ways, with Host and Origin translated", async (t) => {
  const app = await startEcho(t);
  const { port, registry } = await startProxy(t, { bakery: app });
  const own = `http://bakery.localhost:${port}`;
  const { socket, got } = openSocket(
    t,
    port,
    `${handshake(`bakery.localhost:${port}`, "/ws?token=1", `Origin: ${own}\r\n`)}early `,
  );
  await until("the echo is back", () => got.text.endsWith("hello early "));
  assert.match(got.text, /^HTTP\/1.1 101 /);
  assert.match(got.text, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/);
  const seen = app.requests[0];
  assert.equal(seen?.url, "/ws?token=1");
  assert.equal(seen?.headers.host, `localhost:${port}`);
  assert.equal(seen?.headers.origin, `http://localhost:${port}`);
  socket.write("late");
  await until("the second echo is back", () => got.text.endsWith("late"));

  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const plain = openSocket(t, port, handshake(`localhost:${port}`));
  await until("plain localhost works too", () => plain.got.text.endsWith("hello "));
});

test("the real WebSocket client works through the proxy", async (t) => {
  const app = await startApp(t);
  app.server.on("upgrade", (req, socket: Socket) => {
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    app.sockets.add(socket);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(Buffer.from([0x81, 2, 0x68, 0x69]));
  });
  const { port, registry } = await startProxy(t, { bakery: app });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
  const [message] = (await once(socket, "message")) as [MessageEvent];
  assert.equal(message.data, "hi");
  await app.stop();
  await once(socket, "close");
});

test("a foreign Host or Origin gets no further with a WebSocket", async (t) => {
  const app = await startEcho(t);
  const { port, registry } = await startProxy(t, { bakery: app, salon: await startEcho(t) });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  for (const host of [`evil.example:${port}`, "bakery.localhost", `x.bakery.localhost:${port}`]) {
    const { got } = openSocket(t, port, handshake(host));
    await until("it is refused", () => got.closed);
    assert.match(got.text, /^HTTP\/1.1 421 /);
  }
  assert.equal(app.requests.length, 0);

  for (const origin of ["https://evil.example", `http://salon.localhost:${port}`]) {
    const { got } = openSocket(
      t,
      port,
      handshake(`bakery.localhost:${port}`, "/", `Origin: ${origin}\r\n`),
    );
    await until("the app has it", () => got.text.endsWith("hello "));
    assert.equal(app.requests.at(-1)?.headers.origin, origin, "for the app to refuse");
  }
});

test("other upgrades are not passed on, and leave no unchecked connection", async (t) => {
  const app = await startEcho(t);
  const { port } = await startProxy(t, { bakery: app });
  const host = `bakery.localhost:${port}`;
  const h2c = `GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABk\r\n\r\n`;
  const { got } = openSocket(t, port, h2c);
  await until("there is a reply", () => /\r\n\r\n./.test(got.text));
  assert.doesNotMatch(got.text, / 101 /);
  assert.ok(!app.requests.some(({ method }) => method === "WS"));

  // After a refused handshake the connection ends, so nothing can follow on it.
  const refused = await askRaw(
    port,
    `${handshake(host, "/refuse")}GET /second HTTP/1.1\r\nHost: evil.example\r\n\r\n`,
  );
  assert.match(refused, /^HTTP\/1.1 403 Forbidden\r\n/);
  assert.match(refused, /\r\n\r\nno$/);
  assert.ok(!app.requests.some(({ url }) => url === "/second"));
});

test("WebSockets to projects that can't answer get a page", async (t) => {
  const app = await startEcho(t);
  const { port, registry } = await startProxy(t, { bakery: app, salon: await startApp(t) });
  await app.stop();
  const statusOf = async (host: string) => {
    const { got } = openSocket(t, port, handshake(host));
    await until("it is refused", () => got.closed);
    return got.text.slice(9, 12);
  };
  assert.equal(await statusOf(`bakery.localhost:${port}`), "502");
  await registry.setRun("bakery", null);
  assert.equal(await statusOf(`bakery.localhost:${port}`), "503");
  assert.equal(await statusOf(`nobody.localhost:${port}`), "404");
  assert.equal(await statusOf(`localhost:${port}`), "404");
});

test("when one end of a WebSocket goes, so does the other", async (t) => {
  const app = await startEcho(t);
  const { port } = await startProxy(t, { bakery: app });
  const join = async () => {
    app.sockets.clear();
    const opened = openSocket(t, port, handshake(`bakery.localhost:${port}`));
    await until("it is open", () => opened.got.text.endsWith("hello "));
    const [server] = app.sockets as unknown as [Socket];
    return { ...opened, server: [...app.sockets][0] ?? server };
  };
  const leaving = [
    (socket: Socket) => socket.destroy(),
    (socket: Socket) => socket.end(),
    (socket: Socket) => socket.resetAndDestroy(),
  ];
  for (const leave of leaving) {
    const browserLeaves = await join();
    leave(browserLeaves.socket);
    await until("the server's side is closed", () => browserLeaves.server.destroyed);
    const serverLeaves = await join();
    leave(serverLeaves.server);
    await until("the browser's side is closed", () => serverLeaves.got.closed);
  }
});

test("closing the proxy closes everything it had open", async (t) => {
  const app = await startEcho(t);
  const { port, proxy } = await startProxy(t, { bakery: app });
  const { got } = openSocket(t, port, handshake(`bakery.localhost:${port}`));
  await until("it is open", () => got.text.endsWith("hello "));
  await proxy.close();
  await until("the browser's side is closed", () => got.closed);
  const again = createServer();
  track(again);
  again.listen({ port, host: "127.0.0.1", exclusive: true });
  await once(again, "listening");
  again.close();
});
