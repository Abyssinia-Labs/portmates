import assert from "node:assert/strict";
import { once } from "node:events";
import * as http from "node:http";
import { createServer } from "node:net";
import { test } from "node:test";
import { isOurProxy } from "../../src/proxy/index.ts";
import { ask, askRaw, freePort, startApp, startProxy, until } from "./helpers.ts";

test("only exact addresses are served", async (t) => {
  const app = await startApp(t);
  const { port, registry } = await startProxy(t, { bakery: app });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];

  const refused = [
    "evil.example",
    `evil.example:${port}`,
    `localhost.evil.example:${port}`,
    `bakery.localhost.evil.example:${port}`,
    `evil.example#.localhost:${port}`,
    `a.bakery.localhost:${port}`,
    `.localhost:${port}`,
    `-bakery.localhost:${port}`,
    `bakery.localhost.:${port}`,
    `user@bakery.localhost:${port}`,
    `127.0.0.2:${port}`,
    `0.0.0.0:${port}`,
    "localhost",
    "bakery.localhost",
    "localhost:1",
    `localhost:0${port}`,
    `localhost:${port} `.concat("x"),
  ];
  for (const host of refused) {
    assert.equal((await ask(port, "/", { host })).status, 421, `Host ${JSON.stringify(host)}`);
  }
  assert.equal(app.requests.length, 0);

  for (const host of ["bakery.localhost", "localhost", "127.0.0.1", "[::1]"]) {
    const reply = await ask(port, "/", { host: `${host}:${port}` });
    assert.equal(reply.body, "ok", host);
  }
});

test("a request can't name a host in any other way", async (t) => {
  const app = await startApp(t);
  const { port } = await startProxy(t, { bakery: app });
  const good = `Host: bakery.localhost:${port}\r\n`;
  const end = "Connection: close\r\n\r\n";

  assert.match(await askRaw(port, `GET / HTTP/1.1\r\nHost:\r\n${end}`), /^HTTP\/1.1 421 /);
  const twoHosts = `GET / HTTP/1.1\r\n${good}Host: evil.example\r\n${end}`;
  assert.match(await askRaw(port, twoHosts), /^HTTP\/1.1 4\d\d /);
  assert.match(await askRaw(port, `GET / HTTP/1.0\r\n\r\n`), /^HTTP\/1.1 421 /);
  assert.match(
    await askRaw(port, `GET http://evil.example/ HTTP/1.1\r\n${good}${end}`),
    /^HTTP\/1.1 400 /,
  );
  assert.equal(await askRaw(port, `CONNECT evil.example:80 HTTP/1.1\r\n${good}\r\n`), "");
  assert.equal(app.requests.length, 0);
});

test("listens on both loopback addresses and nothing else", async (t) => {
  const app = await startApp(t);
  const { port, proxy } = await startProxy(t, { bakery: app });
  assert.deepEqual(proxy.ports, [port]);
  for (const address of ["127.0.0.1", "::1"]) {
    const reply = await ask(port, "/", { address, host: `bakery.localhost:${port}` });
    assert.equal(reply.body, "ok");
  }
  // If it held every interface, this would fail.
  const other = createServer().listen({ port, host: "0.0.0.0", exclusive: true });
  await once(other, "listening");
  other.close();
});

test("a named request reaches its project, which believes it is at localhost", async (t) => {
  const bakery = await startApp(t);
  const salon = await startApp(t);
  const { port } = await startProxy(t, { bakery, salon });
  const own = `http://bakery.localhost:${port}`;

  await ask(port, "/a?b=c&d", {
    host: `bakery.localhost:${port}`,
    headers: {
      Origin: own,
      Referer: `${own}/page?x=1`,
      Cookie: "a=1",
      Connection: "keep-alive, X-Private",
      "X-Private": "1",
      "Proxy-Authorization": "secret",
      TE: "trailers",
    },
  });
  assert.equal(salon.requests.length, 0);
  const seen = bakery.requests[0];
  assert.equal(seen?.url, "/a?b=c&d");
  assert.equal(seen?.headers.host, `localhost:${port}`);
  assert.equal(seen?.headers.origin, `http://localhost:${port}`);
  assert.equal(seen?.headers.referer, `http://localhost:${port}/page?x=1`);
  assert.equal(seen?.headers.cookie, "a=1");
  for (const name of ["x-private", "proxy-authorization", "te", "x-forwarded-host"]) {
    assert.equal(seen?.headers[name], undefined, name);
  }
});

test("a foreign Origin or Referer never becomes the project's own", async (t) => {
  const bakery = await startApp(t);
  const { port } = await startProxy(t, { bakery, salon: await startApp(t) });
  const own = `http://localhost:${port}`;
  const foreign = [
    "https://evil.example",
    `http://salon.localhost:${port}`,
    `http://bakery.localhost:${port}.evil.example`,
    `http://bakery.localhost:${port}@evil.example`,
    `http://bakery.localhost:${port + 1}`,
    `https://bakery.localhost:${port}`,
    `http://evil.bakery.localhost:${port}`,
    `http://BAKERY.localhost:${port}`,
    "null",
  ];
  for (const origin of foreign) {
    const headers = { Origin: origin, Referer: `${origin}/x` };
    await ask(port, "/", { host: `bakery.localhost:${port}`, headers });
    const seen = bakery.requests.at(-1);
    assert.equal(seen?.headers.origin, origin);
    assert.equal(seen?.headers.referer, `${origin}/x`);
  }

  // A page at plain localhost may be another project: the default one.
  const headers = { Origin: own, Referer: `${own}/x` };
  await ask(port, "/", { host: `bakery.localhost:${port}`, headers });
  assert.equal(bakery.requests.at(-1)?.headers.origin, "null");
  assert.equal(bakery.requests.at(-1)?.headers.referer, undefined);
});

test("redirects to localhost go back to the named address, others are left alone", async (t) => {
  let location = "";
  const app = await startApp(t, (_req, res) => {
    res.writeHead(302, { Location: location }).end();
  });
  const { port, registry } = await startProxy(t, { bakery: app });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const cases: [string, string][] = [
    [`http://localhost:${port}/home?a=1#b`, `http://bakery.localhost:${port}/home?a=1#b`],
    [`http://localhost:${port}`, `http://bakery.localhost:${port}`],
    ["/home", "/home"],
    ["https://evil.example/", "https://evil.example/"],
    [`http://localhost:${port}@evil.example/`, `http://localhost:${port}@evil.example/`],
    [`http://localhost:${port}0/`, `http://localhost:${port}0/`],
    [`http://localhost:${port + 1}/`, `http://localhost:${port + 1}/`],
  ];
  for (const [sent, expected] of cases) {
    location = sent;
    const named = await ask(port, "/", { host: `bakery.localhost:${port}` });
    assert.equal(named.headers.location, expected);
    assert.equal((await ask(port, "/")).headers.location, sent, "plain localhost is unchanged");
  }
});

test("a project's apps can call each other", async (t) => {
  const web = await startApp(t);
  const { port, proxy, add } = await startProxy(t, {});
  const allowed = `http://localhost:${port}`;
  const admin = await startApp(t, (_req, res) => {
    res.writeHead(200, { "Access-Control-Allow-Origin": allowed }).end();
  });
  const adminPort = await freePort();
  add("bakery", web.port, {
    ports: [
      { app: "web", publicPort: port, privatePort: web.port },
      { app: "admin", publicPort: adminPort, privatePort: admin.port },
    ],
  });
  await proxy.sync();

  const call = (origin: string) =>
    ask(adminPort, "/", { host: `bakery.localhost:${adminPort}`, headers: { Origin: origin } });
  const own = `http://bakery.localhost:${port}`;
  const reply = await call(own);
  assert.equal(admin.requests[0]?.headers.origin, allowed);
  assert.equal(reply.headers["access-control-allow-origin"], own);
  const foreign = await call("https://evil.example");
  assert.equal(foreign.headers["access-control-allow-origin"], allowed);
});

test("plain localhost goes to the default project untouched, else lists projects", async (t) => {
  const bakery = await startApp(t);
  const { port, registry } = await startProxy(t, { bakery, salon: await startApp(t) });
  const list = await ask(port, "/anything");
  assert.equal(list.status, 404);
  assert.match(list.body, new RegExp(`href="http://bakery.localhost:${port}/"`));
  assert.match(list.body, new RegExp(`href="http://salon.localhost:${port}/"`));

  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const origin = `http://localhost:${port}`;
  assert.equal((await ask(port, "/x", { headers: { Origin: origin } })).body, "ok");
  assert.equal(bakery.requests[0]?.headers.host, `localhost:${port}`);
  assert.equal(bakery.requests[0]?.headers.origin, origin);

  await registry.setRun("bakery", null);
  const stopped = await ask(port, "/");
  assert.match(stopped.body, /Running projects/);
  assert.doesNotMatch(stopped.body, /bakery/);
});

test("each port sends plain localhost to its own project", async (t) => {
  const { port, registry, proxy, add } = await startProxy(t, { bakery: await startApp(t) });
  const answers = async (text: string) => {
    const app = await startApp(t, (_req, res) => void res.end(text));
    return app.port;
  };
  const web = await answers("salon's web");
  const admin = await answers("salon's admin");
  // Another test can be given the same port in between, so it takes another then.
  let other = 0;
  while (!proxy.ports.includes(other)) {
    registry.state.checkouts = registry.state.checkouts.filter(({ name }) => name !== "salon");
    other = await freePort();
    add("salon", web, {
      ports: [
        { app: "web", publicPort: port, privatePort: web },
        { app: "admin", publicPort: other, privatePort: admin },
      ],
    });
    await proxy.sync();
  }
  registry.state.plainLocalhost = [
    { port, name: "bakery" },
    { port: other, name: "salon" },
  ];
  for (const host of ["localhost", "127.0.0.1"]) {
    assert.equal((await ask(port, "/", { host: `${host}:${port}` })).body, "ok");
    assert.equal((await ask(other, "/", { host: `${host}:${other}` })).body, "salon's admin");
  }
  registry.state.plainLocalhost = [{ port: other, name: "salon" }];
  assert.match((await ask(port, "/")).body, /Running projects/);
  assert.equal((await ask(other, "/")).body, "salon's admin");
});

test("clear pages for projects that can't answer", async (t) => {
  const bakery = await startApp(t);
  const { port, registry } = await startProxy(t, { bakery, salon: await startApp(t) });
  const visit = (name: string) => ask(port, "/", { host: `${name}.localhost:${port}` });

  const unknown = await visit("nobody");
  assert.equal(unknown.status, 404);
  assert.match(unknown.body, /There is no project called nobody/);

  await bakery.stop();
  const silent = await visit("bakery");
  assert.equal(silent.status, 502);
  assert.match(silent.body, /bakery isn’t answering yet/);

  await registry.setRun("bakery", null);
  const stopped = await visit("bakery");
  assert.equal(stopped.status, 503);
  assert.match(stopped.body, /bakery isn’t running/);

  for (const page of [unknown, silent, stopped]) {
    assert.equal(page.headers["cache-control"], "no-store");
    // With no-referrer, the page's button would have no Origin to show.
    const referrer = page === stopped ? "same-origin" : "no-referrer";
    assert.equal(page.headers["referrer-policy"], referrer);
    const policy = String(page.headers["content-security-policy"]);
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|script/);
    assert.doesNotMatch(page.body, /<script/i);
  }
});

test("a project that just started is found without waiting for the next look", async (t) => {
  const { port, add } = await startProxy(t, { salon: await startApp(t) });
  add("bakery", (await startApp(t)).port);
  assert.equal((await ask(port, "/", { host: `bakery.localhost:${port}` })).body, "ok");
});

test("its own address: health and the list", async (t) => {
  const app = await startApp(t);
  const { port } = await startProxy(t, { bakery: app });
  const host = `portmates.localhost:${port}`;
  assert.equal((await ask(port, "/health", { host })).status, 200);
  assert.match((await ask(port, "/", { host })).body, /bakery/);
  assert.equal(await isOurProxy(port), true);
  assert.equal(await isOurProxy(app.port), false);
  await app.stop();
  assert.equal(await isOurProxy(app.port), false);
});

test("isOurProxy isn't fooled by a server with an endless or silent reply", async (t) => {
  const endless = await startApp(t, (_req, res) => {
    const more = (): void => {
      while (res.write("x".repeat(1024)));
    };
    res.on("drain", more);
    more();
  });
  const silent = await startApp(t, () => {});
  assert.deepEqual(await Promise.all([isOurProxy(endless.port), isOurProxy(silent.port)]), [
    false,
    false,
  ]);
});

test("follows projects, and leaves a taken port to whoever has it", async (t) => {
  const bakery = await startApp(t);
  const taken = await startApp(t);
  const { port, proxy, registry, add, log } = await startProxy(t, { bakery });
  add("salon", 1, { ports: [{ app: "web", publicPort: taken.port, privatePort: 1 }] });
  // This server holds every interface, where macOS would let us in beside it.
  const wildcard = http.createServer((_req, res) => res.end("theirs")).listen(0);
  await once(wildcard, "listening");
  t.after(() => wildcard.close());
  const wildcardPort = (wildcard.address() as { port: number }).port;
  add("music", 1, { ports: [{ app: "web", publicPort: wildcardPort, privatePort: 1 }] });

  await proxy.sync();
  await proxy.sync();
  assert.deepEqual(proxy.ports, [port]);
  assert.equal((await ask(taken.port, "/")).body, "ok");
  assert.equal((await ask(wildcardPort, "/")).body, "theirs");
  assert.deepEqual(log.filter((line) => line.includes("taken")).length, 2);

  for (const name of ["bakery", "salon", "music"]) await registry.setRun(name, null);
  await proxy.sync();
  assert.deepEqual(proxy.ports, []);
  assert.equal(proxy.anyRunning, false);
  await until("the port is free", () =>
    ask(port, "/").then(
      () => false,
      () => true,
    ),
  );
});

test("hostile project names in the registry are never routed to or shown", async (t) => {
  const app = await startApp(t);
  const { port, proxy, add } = await startProxy(t, { bakery: app });
  for (const name of [
    "<script>alert(1)</script>",
    "evil.example/x",
    'a" onclick="x',
    "a\r\nSet-Cookie: x=1",
    "portmates",
    "",
  ]) {
    add(name, app.port);
  }
  await proxy.sync();
  const own = await ask(port, "/", { host: `portmates.localhost:${port}` });
  const chooser = await ask(port, "/callback?state=x&code=y");
  for (const { body, headers } of [own, chooser]) {
    assert.doesNotMatch(body, /script|evil|onclick|Set-Cookie/);
    assert.equal(headers["set-cookie"], undefined);
    assert.equal(body.match(/<li>/g)?.length, 1);
  }
});
