import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { type TestContext, test } from "node:test";
import * as zlib from "node:zlib";
import { Logins } from "../../src/proxy/logins.ts";
import { type App, ask, askRaw, type Setup, startApp, startProxy } from "./helpers.ts";

const authorizeUrl = (port: number, state: string, provider = "https://provider.example"): string =>
  `${provider}/authorize?${new URLSearchParams({
    client_id: "id",
    redirect_uri: `http://localhost:${port}/callback`,
    state,
  })}`;

/** Two projects whose servers redirect to whatever URL the test asks for. */
async function twoProjects(t: TestContext): Promise<Setup & { bakery: App; salon: App }> {
  const redirecting: RequestListener = (req, res) => {
    const to = new URL(req.url ?? "", "http://x").searchParams.get("to");
    if (to) res.writeHead(302, { Location: to });
    res.end("ok");
  };
  const bakery = await startApp(t, redirecting);
  const salon = await startApp(t, redirecting);
  return { ...(await startProxy(t, { bakery, salon })), bakery, salon };
}

const login = (port: number, name: string, url: string) =>
  ask(port, `/login?to=${encodeURIComponent(url)}`, { host: `${name}.localhost:${port}` });

const isChooser = (body: string): boolean => body.includes("Which project is this login for?");

test("a callback goes once to the project that started the login", async (t) => {
  const { port, registry } = await twoProjects(t);
  registry.state.plainLocalhost = [{ port, name: "salon" }];
  await login(port, "bakery", authorizeUrl(port, "s1"));

  const path = "/callback?code=a%2Fb+c&state=s1&iss=https%3A%2F%2Fp&empty=";
  assert.equal((await ask(port, path, { method: "HEAD" })).status, 200, "HEAD uses nothing up");
  const reply = await ask(port, path);
  assert.equal(reply.status, 307);
  assert.equal(reply.headers.location, `http://bakery.localhost:${port}${path}`);
  assert.equal(reply.headers["cache-control"], "no-store");
  assert.equal(reply.headers["referrer-policy"], "no-referrer");

  // The second time it is unknown, and the default project doesn't get it either.
  const again = await ask(port, path);
  assert.equal(again.status, 200);
  assert.ok(isChooser(again.body));
});

test("an error callback is routed like a successful one", async (t) => {
  const { port } = await twoProjects(t);
  await login(port, "bakery", authorizeUrl(port, "s1"));
  const reply = await ask(port, "/callback?error=access_denied&state=s1");
  assert.equal(
    reply.headers.location,
    `http://bakery.localhost:${port}/callback?error=access_denied&state=s1`,
  );
});

test("a login can't be tied to a project by a URL that wouldn't call it back", async (t) => {
  const { port } = await twoProjects(t);
  const url = (redirect: string, extra = "") =>
    `https://provider.example/authorize?state=s1&redirect_uri=${encodeURIComponent(redirect)}${extra}`;
  for (const bad of [
    url(`http://localhost:${port + 1}/callback`),
    url("http://localhost/callback"),
    url(`https://localhost:${port}/callback`),
    url(`http://localhost:${port}@evil.example/callback`),
    url(`http://evil.example:${port}/callback`),
    url(`http://localhost:${port}/callback`, "&state=s2"),
    url(`http://localhost:${port}/callback`, "&redirect_uri=http://localhost:1/"),
    `https://provider.example/authorize?redirect_uri=${encodeURIComponent(`http://localhost:${port}/`)}&state=`,
    "https://provider.example/authorize?state=s1",
    "http://[bad?redirect_uri=x&state=s1",
  ]) {
    await login(port, "bakery", bad);
    for (const state of ["s1", "s2"]) {
      const reply = await ask(port, `/callback?code=c&state=${state}`);
      assert.ok(isChooser(reply.body), bad);
    }
  }
});

test("only a registered, running project gets a callback", async (t) => {
  const { port, registry, add, salon } = await twoProjects(t);
  const callback = () => ask(port, "/callback?code=c&state=s1");
  await login(port, "bakery", authorizeUrl(port, "s1"));

  await registry.setRun("bakery", null);
  const stopped = await callback();
  assert.equal(stopped.status, 503);
  assert.match(stopped.body, /bakery isn&#39;t running/);

  // Another folder that got the same name isn't the project that started it.
  await registry.remove("bakery");
  assert.ok(isChooser((await callback()).body));
  add("bakery", salon.port, { dir: "/projects/other" });
  assert.ok(isChooser((await callback()).body));

  // Started again, it can still finish: nothing used the login up.
  await registry.remove("bakery");
  add("bakery", salon.port);
  assert.equal((await callback()).status, 307);
});

test("logins expire, and the oldest make room", () => {
  let now = 0;
  const logins = new Logins(() => now);
  const bakery = { name: "bakery", dir: "/a", plain: false };
  logins.add("old", bakery);
  now = 10 * 60_000 - 1;
  assert.deepEqual(logins.find("old"), bakery);
  now += 1;
  assert.equal(logins.find("old"), null);
  assert.equal(logins.size, 0);

  for (let i = 0; i < 1500; i++) logins.add(`s${i}`, bakery);
  assert.equal(logins.size, 1000);
  assert.equal(logins.find("s499"), null);
  assert.deepEqual(logins.find("s500"), bakery);
});

test("an expired state is unknown to the proxy", async (t) => {
  const { port, clock } = await twoProjects(t);
  await login(port, "bakery", authorizeUrl(port, "s1"));
  clock.now += 10 * 60_000;
  assert.ok(isChooser((await ask(port, "/callback?code=c&state=s1")).body));
});

test("a state that two projects use belongs to neither", async (t) => {
  const { port } = await twoProjects(t);
  await login(port, "bakery", authorizeUrl(port, "static"));
  await login(port, "salon", authorizeUrl(port, "static"));
  assert.ok(isChooser((await ask(port, "/callback?code=c&state=static")).body));
});

test("repeated state parameters are never routed", async (t) => {
  const { port, registry, bakery, salon } = await twoProjects(t);
  registry.state.plainLocalhost = [{ port, name: "salon" }];
  await login(port, "bakery", authorizeUrl(port, "s1"));
  const before = bakery.requests.length + salon.requests.length;
  for (const query of [
    "state=s1&state=s2",
    "state=s2&state=s1",
    "state=s1&state=s1",
    "state=s1&st%61te=s2",
  ]) {
    assert.ok(isChooser((await ask(port, `/callback?code=c&${query}`)).body), query);
  }
  const split = await ask(port, "/callback?state=s1", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "code=c&state=s2",
  });
  assert.ok(isChooser(split.body), "one in the address, one in the form");
  assert.equal(bakery.requests.length + salon.requests.length, before);
  // Array-style names are other parameters; frameworks read them apart from ours.
  assert.equal((await ask(port, "/callback?code=c&state=s1&state[]=s2")).status, 307);
});

test("the chooser asks even when a default is set, and escapes what it shows", async (t) => {
  const { port, registry, bakery, salon } = await twoProjects(t);
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const path = `/call"><script>alert(1)</script>?code='"<b>&state=</a><img src=x>`;
  const raw = path.replaceAll(" ", "%20");
  const reply = await ask(port, raw);
  assert.ok(isChooser(reply.body));
  assert.doesNotMatch(reply.body, /<script|<img|<b>|"><|'"/);
  const links = [...reply.body.matchAll(/href="([^"]*)"/g)].map(([, link]) =>
    (link ?? "").replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))),
  );
  assert.deepEqual(links, [
    `http://bakery.localhost:${port}${raw}`,
    `http://salon.localhost:${port}${raw}`,
  ]);
  assert.equal(bakery.requests.length + salon.requests.length, 0);
});

test("a hostile path can't change where a callback goes, or add headers", async (t) => {
  const { port } = await twoProjects(t);
  const paths = [
    "//evil.example/callback",
    "/\\evil.example/callback",
    "/@evil.example/callback",
    "/.evil.example/callback",
    "/callback%0d%0aSet-Cookie:%20x=1",
  ];
  for (const [index, path] of paths.entries()) {
    await login(port, "bakery", authorizeUrl(port, `s${index}`));
    const reply = await askRaw(
      port,
      `GET ${path}?code=c&state=s${index} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(reply, /^HTTP\/1.1 307 /, path);
    const location = /^Location: (.*)$/im.exec(reply)?.[1] ?? "";
    assert.equal(new URL(location).origin, `http://bakery.localhost:${port}`, path);
    assert.doesNotMatch(reply, /^Set-Cookie/im);
    assert.match(location, /^[\x21-\x7e]+$/);
  }
  // Node refuses raw bytes like these today; what matters is that they don't get through.
  await login(port, "bakery", authorizeUrl(port, "s"));
  const bytes = await askRaw(
    port,
    `GET /callback\u00e9\u0085?code=c&state=s HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`,
  );
  assert.match(bytes, /^[\r\n\x20-\x7e]+$/);
});

const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
    Origin: "https://provider.example",
  },
  body: new URLSearchParams(fields).toString(),
});

test("ordinary forms at plain localhost reach the default project whole", async (t) => {
  const bakery = await startApp(t);
  const { port, registry } = await startProxy(t, { bakery });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const type = { "Content-Type": "application/x-www-form-urlencoded" };

  const small = "name=a&note=b+c%21";
  await ask(port, "/save", { method: "POST", headers: type, body: small });
  assert.equal(bakery.requests.at(-1)?.body, small);

  const large = `note=${"x".repeat(300_000)}`;
  await ask(port, "/save", { method: "POST", headers: type, body: large });
  assert.equal(bakery.requests.at(-1)?.body, large);
  // Without a length up front, the limit is only noticed on the way.
  await ask(port, "/save", {
    method: "POST",
    headers: { ...type, "Transfer-Encoding": "chunked" },
    body: large,
  });
  assert.equal(bakery.requests.at(-1)?.body, large);

  // The app's own page may well have fields called state and code.
  const address = "state=CA&code=SAVE10";
  await ask(port, "/save", {
    method: "POST",
    headers: { ...type, Origin: `http://localhost:${port}` },
    body: address,
  });
  assert.equal(bakery.requests.at(-1)?.body, address);
});

test("a login started at plain localhost comes back there", async (t) => {
  const { port, registry, bakery, salon } = await twoProjects(t);
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  await ask(port, `/login?to=${encodeURIComponent(authorizeUrl(port, "s1"))}`);
  // Its cookies are at localhost, so it is served there even if the default moved on.
  registry.state.plainLocalhost = [{ port, name: "salon" }];
  const reply = await ask(port, "/callback?code=c&state=s1");
  assert.equal(reply.status, 200);
  assert.equal(reply.body, "ok");
  assert.equal(bakery.requests.at(-1)?.url, "/callback?code=c&state=s1");
  assert.equal(salon.requests.length, 0);
});

test("a login is learned from JSON however it is sent, and the reply isn't changed", async (t) => {
  let answer: (res: ServerResponse, json: Buffer) => void = () => {};
  let json = Buffer.alloc(0);
  const bakery = await startApp(t, (_req, res) => answer(res, json));
  const { port } = await startProxy(t, { bakery });
  const host = `bakery.localhost:${port}`;
  const type = "application/json; charset=utf-8";

  const encoded =
    (encoding: string, encode: (body: Buffer) => Buffer): typeof answer =>
    (res, body) => {
      res.writeHead(200, { "Content-Type": type, "Content-Encoding": encoding });
      res.end(encode(body));
    };
  const ways: Record<string, typeof answer> = {
    plain: (res, body) => {
      res.writeHead(200, { "Content-Type": type, "Content-Length": body.length }).end(body);
    },
    "in small chunks": (res, body) => {
      res.writeHead(200, { "Content-Type": "application/problem+json" });
      for (let i = 0; i < body.length; i += 7) res.write(body.subarray(i, i + 7));
      res.end();
    },
    gzip: encoded("gzip", (body) => zlib.gzipSync(body)),
    deflate: encoded("deflate", (body) => zlib.deflateSync(body)),
    br: encoded("br", (body) => zlib.brotliCompressSync(body)),
    zstd: encoded("zstd", (body) => zlib.zstdCompressSync(body)),
  };
  for (const [way, how] of Object.entries(ways)) {
    answer = how;
    const state = randomUUID();
    json = Buffer.from(
      JSON.stringify({ data: [{ url: authorizeUrl(port, state) }], redirect: true, note: "é" }),
    );
    const direct = await ask(bakery.port, "/");
    const proxied = await ask(port, "/", { host });
    assert.deepEqual(proxied.raw, direct.raw, way);
    assert.equal(proxied.headers["content-encoding"], direct.headers["content-encoding"]);
    const callback = await ask(port, `/callback?code=c&state=${state}`);
    assert.equal(callback.status, 307, way);
  }
});

test("replies that can't be read for logins still arrive as they were", async (t) => {
  let headers: Record<string, string> = {};
  let body: Buffer = Buffer.alloc(0);
  const bakery = await startApp(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(body);
  });
  const { port } = await startProxy(t, { bakery });
  const state = "s1";
  const url = authorizeUrl(port, state);
  const large = Buffer.from(JSON.stringify({ url, filler: "x".repeat(3_000_000) }));
  const cases: [string, Record<string, string>, Buffer][] = [
    ["oversized", { "Content-Length": String(large.length) }, large],
    ["oversized and chunked", {}, large],
    ["oversized once decompressed", { "Content-Encoding": "gzip" }, zlib.gzipSync(large)],
    ["broken gzip", { "Content-Encoding": "gzip" }, Buffer.from(`{"url":"${url}"}`)],
    ["unknown encoding", { "Content-Encoding": "rot13" }, Buffer.from(`{"url":"${url}"}`)],
    ["not JSON", {}, Buffer.from(`{"url":"${url}"`)],
    ["not said to be JSON", { "Content-Type": "text/html" }, Buffer.from(`{"url":"${url}"}`)],
    ["empty", {}, Buffer.alloc(0)],
  ];
  for (const [what, how, sent] of cases) {
    headers = how;
    body = sent;
    const reply = await ask(port, "/", { host: `bakery.localhost:${port}` });
    assert.equal(reply.raw.compare(sent), 0, what);
    assert.ok(isChooser((await ask(port, `/callback?code=c&state=${state}`)).body), what);
  }
});

test("nothing from a request reaches the log", async (t) => {
  const { port, log, bakery, registry, proxy } = await twoProjects(t);
  await login(port, "bakery", authorizeUrl(port, "SECRETstate"));
  await ask(port, "/SECRETpath?code=SECRETcode&state=SECRETstate");
  await ask(port, "/SECRETpath?code=SECRETcode&state=SECRETother");
  await ask(port, "/", { host: `SECRET.example:${port}` });
  await bakery.stop();
  await ask(port, "/SECRETpath?code=SECRETcode", {
    host: `bakery.localhost:${port}`,
    headers: { Cookie: "SECRETcookie=1" },
  });
  await registry.setRun("bakery", null);
  await proxy.sync();
  assert.ok(log.length > 0);
  assert.doesNotMatch(log.join("\n"), /SECRET|\/projects\//);
});

/**
 * An identity provider that knows one callback address, and gives each code out
 * for one login. And an app that finishes only the logins its browser started.
 */
function strictProvider(callbackUrl: () => string) {
  const codes = new Map<string, string>();
  const handler: RequestListener = (req, res) => {
    const url = new URL(req.url ?? "", "http://provider");
    if (url.pathname === "/authorize") {
      if (url.searchParams.get("redirect_uri") !== callbackUrl()) {
        res.writeHead(400).end("redirect_uri_mismatch");
        return;
      }
      const code = randomUUID();
      codes.set(code, url.searchParams.get("client_id") ?? "");
      const back = new URL(callbackUrl());
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      if (url.searchParams.get("response_mode") === "form_post") {
        res.end(back.searchParams.toString());
        return;
      }
      res.writeHead(302, { Location: back.href }).end();
      return;
    }
    const code = url.searchParams.get("code") ?? "";
    const good = codes.get(code) === url.searchParams.get("client_id");
    codes.delete(code);
    res.writeHead(good ? 200 : 400).end(good ? "token" : "invalid_grant");
  };
  return handler;
}

function appWithLogin(
  name: string,
  how: "redirect" | "json" | "form",
  at: { provider: string; port: number },
): RequestListener {
  const body = async (req: IncomingMessage): Promise<string> => {
    let text = "";
    for await (const chunk of req) text += chunk;
    return text;
  };
  return async (req, res) => {
    const url = new URL(req.url ?? "", `http://${req.headers.host}`);
    if (url.pathname === "/login") {
      const state = randomUUID();
      const authorize = new URL(`${at.provider}/authorize`);
      authorize.searchParams.set("client_id", name);
      // As frameworks do: the address it believes it has.
      authorize.searchParams.set("redirect_uri", `http://${req.headers.host}/callback`);
      authorize.searchParams.set("state", state);
      if (how === "form") authorize.searchParams.set("response_mode", "form_post");
      res.setHeader("Set-Cookie", `state=${state}; HttpOnly; SameSite=Lax`);
      if (how === "json") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ url: authorize.href, redirect: true }));
      } else res.writeHead(302, { Location: authorize.href }).end();
      return;
    }
    const params = req.method === "POST" ? new URLSearchParams(await body(req)) : url.searchParams;
    if (req.headers.cookie !== `state=${params.get("state")}`) {
      res.writeHead(403).end("state mismatch");
      return;
    }
    const query = new URLSearchParams({ client_id: name, code: params.get("code") ?? "" });
    const token = await fetch(`${at.provider}/token?${query}`);
    res.writeHead(token.status).end(`${name} ${await token.text()}`);
  };
}

for (const how of ["redirect", "json", "form"] as const) {
  test(`two overlapping logins finish in their own projects (${how})`, async (t) => {
    const at = { provider: "", port: 0 };
    const bakery = await startApp(t, appWithLogin("bakery", how, at));
    const salon = await startApp(t, appWithLogin("salon", how, at));
    const { port } = await startProxy(t, { bakery, salon });
    const provider = await startApp(
      t,
      strictProvider(() => `http://localhost:${port}/callback`),
    );
    at.provider = `http://localhost:${provider.port}`;

    // A browser, as far as this needs one: cookies per host, one hop at a time.
    const begin = async (name: string) => {
      const reply = await ask(port, "/login", { host: `${name}.localhost:${port}` });
      const url = how === "json" ? JSON.parse(reply.body).url : reply.headers.location;
      const cookie = reply.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
      return { name, cookie, url: new URL(url) };
    };
    const authorize = async ({ url }: { url: URL }) => {
      const reply = await ask(provider.port, url.pathname + url.search);
      if (how === "form") return { path: "/callback", body: reply.body };
      const back = new URL(reply.headers.location ?? "");
      assert.equal(back.origin, `http://localhost:${port}`);
      return { path: back.pathname + back.search, body: "" };
    };
    const finish = async (
      { name, cookie }: { name: string; cookie: string },
      { path, body }: { path: string; body: string },
    ) => {
      const options =
        how === "form"
          ? {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "null" },
              body,
            }
          : {};
      const hop = await ask(port, path, options);
      assert.equal(hop.status, 307);
      const next = new URL(hop.headers.location ?? "");
      assert.equal(next.host, `${name}.localhost:${port}`);
      return ask(port, next.pathname + next.search, {
        ...options,
        host: next.host,
        headers: { ...options.headers, Cookie: cookie },
      });
    };

    const [first, second] = [await begin("bakery"), await begin("salon")];
    const [firstBack, secondBack] = [await authorize(first), await authorize(second)];
    // They come back in the other order.
    const secondDone = await finish(second, secondBack);
    const firstDone = await finish(first, firstBack);
    assert.equal(secondDone.body, "salon token");
    assert.equal(firstDone.body, "bakery token");
  });
}

test("a form_post callback nobody knows is sent on as a form by the chooser", async (t) => {
  const bakery = await startApp(t);
  const { port, registry } = await startProxy(t, { bakery });
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const reply = await ask(port, "/callback", form({ state: "s1", code: `"><script>`, user: "é" }));
  assert.ok(isChooser(reply.body));
  assert.equal(bakery.requests.length, 0);
  assert.match(
    reply.body,
    new RegExp(`<button formaction="http://bakery.localhost:${port}/callback">bakery</button>`),
  );
  assert.match(reply.body, /<form method="post">/);
  assert.match(reply.body, /name="code" value="&#34;&#62;&#60;script&#62;"/);
  assert.match(reply.body, /name="user" value="é"/);
  assert.doesNotMatch(reply.body, /<script/);
});
