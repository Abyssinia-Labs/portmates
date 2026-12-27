import assert from "node:assert/strict";
import { once } from "node:events";
import * as http from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { type TestContext, test } from "node:test";
import { InstallFailed } from "../../src/install.ts";
import { CommandMissing, type Plan } from "../../src/proxy/starts.ts";
import type { Checkout, LastRun } from "../../src/types.ts";
import { type App, ask, type Reply, type Setup, startApp, startProxy, until } from "./helpers.ts";

const HERE = import.meta.dirname;
const HOUR = 60 * 60_000;

const ranBefore = (more: Partial<LastRun> = {}): LastRun => ({
  command: ["bun", "run", "dev"],
  cwd: HERE,
  startedAt: Date.now() - 3 * HOUR,
  endedAt: Date.now() - 2 * HOUR,
  background: true,
  failed: false,
  ...more,
});

/** A proxy with bakery stopped, and salon running beside it. */
async function withStopped(t: TestContext, more: Partial<Checkout> = {}) {
  const [app, salon] = [await startApp(t), await startApp(t)];
  const setup = await startProxy(t, { salon });
  setup.add("bakery", app.port, { dir: HERE, run: null, lastRun: ranBefore(), ...more });
  const host = `bakery.localhost:${setup.port}`;
  const origin = `http://${host}`;
  const visit = (path = "/", headers = {}, method = "GET"): Promise<Reply> =>
    ask(setup.port, path, { host, headers, method });
  const press = (form: Record<string, string>, headers: Record<string, string | undefined> = {}) =>
    ask(setup.port, "/.portmates/start", {
      host,
      method: "POST",
      body: new URLSearchParams(form).toString(),
      headers: Object.fromEntries(
        Object.entries({
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Sec-Fetch-Mode": "navigate",
          ...headers,
        }).filter(([, value]) => value !== undefined),
      ),
    });
  return { ...setup, app, salon, host, origin, visit, press };
}

/** What the button on a page sends. */
function formOf({ body }: Reply): { path: string; token: string } {
  const value = (name: string): string => {
    const found = new RegExp(`name="${name}" value="([^"]*)"`).exec(body)?.[1];
    assert.ok(found, `the page has ${name}`);
    return found.replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(Number(code)));
  };
  return { path: value("path"), token: value("token") };
}

const textOf = ({ body }: Reply): string =>
  (body.split("<main>")[1] ?? "")
    .replace(/<\/(h1|p|dd|dt|form|pre)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

/** Bakery runs now, as `portmates start` would note it. */
function runs({ registry }: Setup): number {
  const startedAt = Date.now();
  const checkout = registry.state.checkouts.find(({ name }) => name === "bakery") as Checkout;
  checkout.run = { pid: 1, startedAt, background: true };
  const { endedAt: _, ...lastRun } = ranBefore({ startedAt });
  checkout.lastRun = lastRun;
  return startedAt;
}

function ends({ registry }: Setup, more: Partial<LastRun>): void {
  const checkout = registry.state.checkouts.find(({ name }) => name === "bakery") as Checkout;
  checkout.run = null;
  Object.assign(checkout.lastRun as LastRun, more);
}

test("the page of a stopped project says why, and has the button", async (t) => {
  const { visit, registry } = await withStopped(t);
  const checkout = registry.state.checkouts.find(({ name }) => name === "bakery") as Checkout;
  const page = await visit();
  assert.equal(page.status, 503);
  assert.match(page.body, /<title>bakery isn’t running<\/title>/);
  assert.match(textOf(page), /It was stopped 2 hours ago\./);
  assert.match(textOf(page), /Start bakery/);
  assert.match(textOf(page), /Runs\nbun run dev bakery\n/);
  assert.ok(textOf(page).includes(`Folder\n${HERE.replace(homedir(), "~")}\n`));
  assert.doesNotMatch(page.body, /<script|http-equiv/i);

  for (const [lastRun, why] of [
    [
      { idle: true, idleHours: 4 },
      /Nobody used it for 4 hours, so Portmates stopped it 2 hours ago\./,
    ],
    [{ idle: true, idleHours: 1 }, /Nobody used it for 1 hour, so/],
    [{ failed: true }, /It ended with an error 2 hours ago\. .*portmates output bakery/],
    [{ endedAt: undefined }, /It was cut off, as by a restart of the Mac\. .*3 hours ago/],
  ] as const) {
    checkout.lastRun = ranBefore(lastRun as Partial<LastRun>);
    assert.match(textOf(await visit()), why);
  }
});

test("pressing it starts the project, and the page opens what was asked for", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools, app, origin, log } = setup;
  let isLaunched = false;
  tools.launch = async () => {
    await until("the test lets it start", () => isLaunched);
    runs(setup);
  };
  let isUp = false;
  tools.answers = async () => isUp;
  await app.stop();

  const path = "/orders?code=se%63ret&x=<b>'\"";
  const asked = path.replace("<b>", "%3Cb%3E").replace('"', "%22");
  const form = formOf(await visit(asked));
  assert.equal(form.path, asked);
  const pressed = await press(form);
  assert.equal(pressed.status, 303);
  assert.equal(pressed.headers.location, origin + asked);

  const first = await visit(asked);
  assert.equal(first.status, 503);
  assert.match(first.body, /<title>bakery is starting<\/title>/);
  assert.match(first.body, /<meta http-equiv="refresh" content="2">/);
  assert.match(textOf(first), /It has been \d seconds?\. This page opens the address/);
  assert.match(textOf(first), /Opens\nbakery\.localhost:\d+\/orders\?…\n/);
  assert.match(textOf(first), /Output\nportmates output bakery\n/);
  assert.doesNotMatch(first.body, /secret|se%63ret|<form/);

  isLaunched = true;
  await until("it runs", () => setup.registry.state.checkouts.some(({ run }) => run?.background));
  assert.match((await visit(asked)).body, /<title>bakery is starting</, "it doesn't answer yet");
  const server = http.createServer((req, res) => res.end(`up ${req.url}`));
  server.listen(app.port, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  isUp = true;
  assert.equal((await visit(asked)).body, `up ${asked}`);
  assert.doesNotMatch(log.join("\n"), /orders|se%63ret|code/, "nothing of the path is logged");
});

test("when it ends before it answers, the page says so and offers another try", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools } = setup;
  tools.launch = async () => {
    tools.launched.push("bakery");
    const startedAt = runs(setup);
    ends(setup, { failed: true, endedAt: startedAt + 2100 });
  };
  await press(formOf(await visit("/orders")));
  await until("it failed", async () => /didn’t start/.test((await visit("/orders")).body));
  const page = await visit("/orders");
  assert.match(
    textOf(page),
    /It ended with an error after 2 seconds\. To see why, run portmates output bakery, or press o in/,
  );
  assert.match(textOf(page), /Try again/);
  assert.doesNotMatch(page.body, /http-equiv/, "it doesn't try again by itself");
  assert.equal((await press(formOf(page))).status, 303);
  await until("it was started again", () => tools.launched.length === 2);
  assert.equal(formOf(page).path, "/orders");
});

test("other reasons why it didn't start are explained, without any output", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools } = setup;
  const failsWith = async (launch: () => Promise<void>): Promise<string> => {
    tools.launch = launch;
    await press(formOf(await visit()));
    await until("it failed", async () => !/is starting/.test((await visit()).body));
    return textOf(await visit());
  };
  assert.match(
    await failsWith(async () => {
      throw new CommandMissing("bu<n");
    }),
    /The command bu<n wasn’t found where your shell looks for programs\..*portmates start bakery/,
  );
  const refused = await failsWith(async () => {
    throw new Error("a secret from the output");
  });
  assert.match(refused, /Something was in its way\. To see why, run portmates output bakery/);
  assert.doesNotMatch(refused, /secret/);
  const ended = await failsWith(async () => {
    const startedAt = runs(setup);
    ends(setup, { failed: false, endedAt: startedAt + 10 });
  });
  assert.match(ended, /It ended after 1 second before it answered\./);
});

test("a project that somebody stops while it starts just isn't running", async (t) => {
  const setup = await withStopped(t);
  setup.tools.launch = async () => {
    runs(setup);
    const { run } = setup.registry.state.checkouts[1] as Checkout;
    (run as NonNullable<typeof run>).stop = "one";
  };
  await setup.press(formOf(await setup.visit()));
  await until("the start is over", async () => {
    ends(setup, { endedAt: Date.now() });
    return !/is starting/.test((await setup.visit()).body);
  });
  assert.match(textOf(await setup.visit()), /bakery isn’t running\n/);
});

test("a command that is a guess is asked about first", async (t) => {
  const { visit, tools, registry } = await withStopped(t);
  const checkout = registry.state.checkouts.find(({ name }) => name === "bakery") as Checkout;
  delete checkout.lastRun;
  checkout.mainDir = "/projects/shop";
  const guess = (from: "main" | "package", main: string | null): void => {
    const start = { command: ["bun", "run", "dev"], cwd: HERE, from, guessed: true };
    tools.plan = async () => ({ kind: "ready", start, main });
  };
  guess("main", "shop");
  const main = textOf(await visit());
  assert.match(main, /bakery hasn’t run yet\n/);
  assert.match(main, /It is a worktree of shop, and would start with the same command\. If that/);
  assert.match(main, /Start it like shop\n/);
  assert.match(main, /Runs\nbun run dev\n/);

  guess("package", null);
  assert.match(
    textOf(await visit()),
    /Portmates found this command in its package\.json\. It is a/,
  );
  delete checkout.mainDir;
  const own = textOf(await visit());
  assert.match(own, /Is that how it starts\?/);
  assert.match(own, /Start it with this command\n/);
});

test("what can't be started gets a page that says what to do, and no button", async (t) => {
  const { visit, press, tools } = await withStopped(t);
  const form = formOf(await visit());
  const cases: [Exclude<Plan, { kind: "ready" }>, RegExp][] = [
    [{ kind: "gone" }, /Its folder is gone: .*\n\n.*portmates forget bakery/],
    [{ kind: "unknown", port: 3000 }, /cd .*\nportmates start -- <your dev command>\n\n.*\{3000\}/],
    [
      {
        kind: "dependencies",
        missing: { dir: "/projects/my shop", install: ["bun", "install"], worktree: true },
      } as Plan & { kind: "dependencies" },
      /aren’t installed\. A worktree needs its own\. Install them, then reload this page:\n\ncd .*my.*shop.*\nbun install\n/,
    ],
    [{ kind: "port", why: "Its command has <3005>.\nportmates setup --port 3005" }, /has <3005>\./],
    [{ kind: "problem", message: "It is broken. Run `portmates doctor`." }, /broken\. Run portma/],
  ];
  for (const [plan, says] of cases) {
    tools.plan = async () => plan;
    const page = await visit();
    assert.equal(page.status, 503);
    assert.match(textOf(page), /bakery can’t start/);
    assert.match(textOf(page), says);
    assert.doesNotMatch(page.body, /<form|<button|<3005>|http-equiv/);
    // The button of a page that was open before doesn't help either.
    assert.equal((await press(form)).body, page.body);
  }
  assert.deepEqual(tools.launched, []);
});

test("a worktree can only install from its page when that was chosen", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools, registry, app } = setup;
  const start = {
    command: ["bun", "run", "dev"],
    cwd: HERE,
    from: "last" as const,
    guessed: false,
  };
  const install = ["bun", "install", "--frozen-lockfile"];
  const needed = {
    ...{ dir: "/projects/fix", lockfile: "bun.lock", command: install, main: "shop", busy: null },
    ...{ why: "missing" as const, isChosen: false },
  };
  const missing = { dir: needed.dir, install, worktree: true };
  tools.plan = async () => ({ kind: "dependencies", missing, needed });
  const off = await visit();
  assert.doesNotMatch(off.body, /<form|<button/);
  assert.match(
    textOf(off),
    /cd .*fix\nbun install --frozen-lockfile\n\nOr have the worktrees of shop install them when they start:\n\nportmates setup shop --install-in-worktrees on\n/,
  );
  const unfinished = { ...needed, why: "unfinished" as const };
  tools.plan = async () => ({ kind: "dependencies", missing, needed: unfinished });
  assert.match(
    textOf(await visit()),
    /only installed in part\..*\n\ncd .*\nrm -rf node_modules && bun/,
  );

  tools.plan = async () => ({ kind: "ready", start, main: null });
  const before = formOf(await visit());
  tools.plan = async () => ({ kind: "ready", start, main: null, install });
  const page = await visit("/orders?code=secret");
  assert.match(textOf(page), /Installs\nbun install --frozen-lockfile\nThen runs\nbun run dev\n/);
  const stale = await press(before);
  assert.equal(stale.status, 403, "that button said nothing about an install");
  assert.deepEqual(tools.launched, []);

  await app.stop();
  tools.launch = async () => {
    const startedAt = runs(setup) - 11_000;
    const { run } = registry.state.checkouts[1] as Checkout;
    const next = { command: start.command, cwd: HERE };
    if (run) run.install = { command: install, dir: needed.dir, startedAt, next };
  };
  assert.equal((await press(formOf(page))).status, 303);
  await until("the install", async () => /installing its packages/.test((await visit()).body));
  const installing = await visit("/orders?code=secret");
  assert.equal(installing.status, 503);
  assert.match(installing.body, /<title>bakery is installing its packages<\/title>/);
  assert.match(installing.body, /<meta http-equiv="refresh" content="2">/);
  assert.match(textOf(installing), /It has been 1\d seconds\. It starts after that, and this page/);
  assert.match(
    textOf(installing),
    /Installs\nbun install --frozen-lockfile\nThen runs\nbun run dev\nOpens\nbakery\.localhost:\d+\/orders\?…\nOutput\nportmates output bakery\n/,
  );
  assert.doesNotMatch(installing.body, /secret/);
  tools.isOwnUser = async () => false;
  assert.doesNotMatch(textOf(await visit()), /bun|frozen/, "other users don't see commands");
  tools.isOwnUser = async () => true;

  // However long that took, the server has its own time to answer.
  const { run } = registry.state.checkouts[1] as Checkout;
  assert.ok(run?.install);
  run.startedAt -= 5 * 60_000;
  run.install.startedAt = run.startedAt;
  assert.match((await visit()).body, /installing its packages/);
  run.install.endedAt = Date.now();
  assert.match((await visit()).body, /<title>bakery is starting</);
});

test("a failed install is explained without what it printed", async (t) => {
  const setup = await withStopped(t);
  setup.tools.launch = async () => {
    const startedAt = runs(setup);
    ends(setup, { failed: true, endedAt: startedAt + 10 });
    throw new InstallFailed("a secret from the output");
  };
  await setup.press(formOf(await setup.visit()));
  await until("it failed", async () => /didn’t start/.test((await setup.visit()).body));
  const text = textOf(await setup.visit());
  assert.match(
    text,
    /Its packages couldn’t be installed\. To see why, run portmates output bakery/,
  );
  assert.match(text, /Try again/);
  assert.doesNotMatch(text, /secret/);
});

test("only the button of Portmates' own page starts a project", async (t) => {
  const { visit, press, tools, app, port, clock, host, log } = await withStopped(t);
  const good = formOf(await visit());
  const refused = async (what: string, reply: Promise<Reply>, says = /Only the button on/) => {
    const page = await reply;
    assert.equal(page.status, 403, what);
    assert.match(textOf(page), says, what);
  };
  for (const Origin of [
    undefined,
    "null",
    "",
    "https://evil.example",
    `http://salon.localhost:${port}`,
    `http://localhost:${port}`,
    `http://bakery.localhost:${port + 1}`,
    `https://bakery.localhost:${port}`,
    `http://bakery.localhost:${port}.evil.example`,
  ]) {
    await refused(`Origin ${Origin}`, press(good, { Origin }));
  }
  for (const site of ["cross-site", "same-site", "none", ""]) {
    await refused(`Sec-Fetch-Site ${site}`, press(good, { "Sec-Fetch-Site": site }));
  }
  for (const mode of ["cors", "no-cors", "same-origin", "websocket"]) {
    await refused(`Sec-Fetch-Mode ${mode}`, press(good, { "Sec-Fetch-Mode": mode }));
  }
  await refused("JSON", press(good, { "Content-Type": "application/json" }));
  await refused("a long form", press({ ...good, more: "x".repeat(100_000) }));

  const outOfDate = /Nothing was started, because this page was out of date/;
  await refused("no token", press({ path: "/" }), outOfDate);
  await refused("a made-up token", press({ path: "/", token: "1.2.3" }), outOfDate);
  const salons = await withStopped(t, { name: "bakery" });
  await refused("another proxy's", press(formOf(await salons.visit())), outOfDate);
  clock.now += HOUR;
  await refused("an expired token", press(good), outOfDate);

  // Everything else that can arrive at that address, or at the project's own ones.
  for (const method of ["GET", "HEAD"]) {
    const reply = await visit("/.portmates/start", {}, method);
    assert.equal(reply.status, 303);
    assert.equal(reply.headers.location, `http://${host}/`);
  }
  for (const method of ["PUT", "DELETE", "OPTIONS"]) {
    assert.equal((await visit("/.portmates/start?x", {}, method)).status, 303);
  }
  for (const method of ["GET", "HEAD", "POST", "PUT", "OPTIONS"]) {
    assert.equal((await visit("/api", {}, method)).status, 503);
  }
  for (const path of ["/", "/.portmates/start"]) {
    const reply = await webSocket(port, host, path);
    assert.match(reply, path === "/" ? /^HTTP\/1\.1 503/ : /^HTTP\/1\.1 400/);
  }
  assert.deepEqual(tools.launched, []);
  assert.deepEqual(app.requests, [], "nothing reached the project");
  assert.doesNotMatch(log.join("\n"), /being started/);

  // The same form does work, so the checks above looked at what they say.
  const fresh = formOf(await visit());
  assert.equal((await press(fresh, { "Sec-Fetch-Site": undefined })).status, 303);
  assert.deepEqual(tools.launched, ["bakery"]);
});

async function webSocket(port: number, host: string, path: string): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
  );
  let reply = "";
  for await (const chunk of socket) reply += String(chunk);
  return reply;
}

test("a token is for one project, one command, and one press", async (t) => {
  const { visit, press, tools, add, port, app } = await withStopped(t);
  add("cafe", app.port, { dir: HERE, run: null, lastRun: ranBefore() });
  const cafe = formOf(await ask(port, "/", { host: `cafe.localhost:${port}` }));
  assert.equal((await press(cafe)).status, 403, "another project's");

  const before = formOf(await visit());
  const { plan } = tools;
  tools.plan = async (checkout) => {
    const found = await plan(checkout);
    if (found.kind === "ready") found.start.command = ["rm", "-rf"];
    return found;
  };
  const changed = await press(before);
  assert.equal(changed.status, 403, "the command isn't what the page said any more");
  assert.match(textOf(changed), /Runs\nrm -rf\n/, "and the page shows the new one");
  assert.deepEqual(tools.launched, []);

  // Started, and ended at once.
  tools.launch = async () => {
    tools.launched.push("bakery");
    throw new Error("no");
  };
  const form = formOf(changed);
  assert.equal((await press(form)).status, 303);
  await until("it failed", async () => /didn’t start/.test((await visit()).body));
  assert.equal((await press(form)).status, 403, "used");
  assert.deepEqual(tools.launched, ["bakery"]);
});

test("another user of this Mac can't press it, nor see the command and the folder", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools, app } = setup;
  const form = formOf(await visit());
  tools.isOwnUser = async () => false;
  const stopped = await visit();
  assert.match(
    textOf(stopped),
    /isn’t running\n.*you are the user whose project.*portmates start/s,
  );
  const page = await press(form);
  assert.equal(page.status, 403);
  assert.match(textOf(page), /not another user of this Mac.*portmates start bakery/);
  assert.deepEqual(tools.launched, []);

  runs(setup);
  await app.stop();
  const starting = await visit();
  assert.match(textOf(starting), /bakery is starting/);
  for (const { body } of [stopped, page, starting]) {
    assert.doesNotMatch(body, /<form|bun run|<dt>Runs|<dt>Folder/);
  }
});

test("the path stays on the project's own address", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, origin, tools } = setup;
  tools.launch = async () => {
    throw new Error("no");
  };
  for (const [path, goesTo] of [
    ["//evil.example/x", "//evil.example/x"],
    ["/\\evil.example", "/\\evil.example"],
    ["https://evil.example/", "/"],
    ["@evil.example/", "/"],
    [".evil.example/", "/"],
    ["", "/"],
    ["/a\r\nSet-Cookie: x=1", "/"],
    ["/é", "/"],
    ["/.portmates/start", "/"],
    ["/.portmates/start?x", "/"],
  ] as const) {
    const { token } = formOf(await visit());
    const { status, headers } = await press({ path, token });
    assert.equal(status, 303, path);
    assert.equal(headers.location, origin + goesTo, path);
    assert.equal(new URL(headers.location as string).origin, origin);
    assert.equal(headers["set-cookie"], undefined);
    await until("it failed", async () => /didn’t start/.test((await visit()).body));
  }
  const page = await visit("//evil.example/%22%3E");
  assert.equal(formOf(page).path, "//evil.example/%22%3E");
});

test("a press never reaches the project, also when it runs", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, app, tools, origin } = setup;
  const form = { ...formOf(await visit()), path: '/a?b="><i>' };
  runs(setup);
  const page = await press(form);
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>bakery is running</);
  assert.ok(
    page.body.includes(`http-equiv="refresh" content="0; url=${origin}/a?b=&#34;&#62;&#60;i&#62;"`),
  );
  await press({}, { Origin: undefined });
  await visit("/.portmates/start?x=1");
  assert.deepEqual(app.requests, []);
  assert.deepEqual(tools.launched, []);
  // Its own paths that only look like it are its own.
  await visit("/.portmates/started");
  assert.equal(app.requests.length, 1);
});

test("a second press while it starts doesn't start it twice", async (t) => {
  const { visit, press, tools } = await withStopped(t);
  const [first, second] = [formOf(await visit()), formOf(await visit())];
  let goOn = () => {};
  tools.launch = ({ name }) => {
    tools.launched.push(name);
    return new Promise((resolve) => {
      goOn = resolve;
    });
  };
  assert.equal((await press(first)).status, 303);
  assert.equal((await press(second)).status, 200);
  assert.deepEqual(tools.launched, ["bakery"]);
  goOn();
});

test("only what a person looks at gets a button", async (t) => {
  const { visit, port, registry } = await withStopped(t);
  for (const dest of ["image", "script", "empty", "iframe"]) {
    const reply = await visit("/x", { "Sec-Fetch-Dest": dest });
    assert.equal(reply.status, 503);
    assert.doesNotMatch(reply.body, /<form|token/, dest);
    assert.match(reply.body, new RegExp(`href="http://bakery\\.localhost:${port}/"`));
  }
  assert.match((await visit("/x", { "Sec-Fetch-Dest": "document" })).body, /<form/);
  // A form of its own can't be sent again, so the button opens the start.
  const own = await visit("/x", { "Sec-Fetch-Dest": "document" }, "POST");
  assert.equal(formOf(own).path, "/");
  // `portmates use` was for one that runs, and the button wouldn't work at plain localhost.
  registry.state.plainLocalhost = [{ port, name: "bakery" }];
  const plain = await ask(port, "/", {});
  assert.doesNotMatch(plain.body, /<form/);
});

test("the list names the stopped projects used last", async (t) => {
  const { port, add, proxy } = await withStopped(t);
  const taken = await startApp(t);
  const ended = (hours: number) => ({
    dir: HERE,
    run: null,
    lastRun: ranBefore({
      startedAt: Date.now() - hours * HOUR,
      endedAt: Date.now() - hours * HOUR,
    }),
  });
  add("cafe", 1, ended(1));
  add("deli", 1, ended(20));
  add("eatery", 1, ended(30));
  add("florist", 1, { ...ended(0.5), dir: "/projects/gone" });
  add("grocer", 1, {
    ...ended(0.5),
    ports: [{ app: "web", publicPort: taken.port, privatePort: 1 }],
  });
  add("cafe-fix", 1, { ...ended(0.1), mainDir: HERE });
  await proxy.sync();
  const page = await ask(port, "/");
  assert.equal(page.status, 404);
  const [running = "", stopped = ""] = page.body.split("<h2>Stopped</h2>");
  assert.match(running, /Running projects/);
  assert.match(running, /salon\.localhost/);
  assert.match(stopped, /Open one to start it\./);
  const links = [...stopped.matchAll(/href="http:\/\/(\w+)\.localhost:(\d+)\//g)];
  assert.deepEqual(
    links.map(([, name]) => name),
    ["cafe", "bakery", "deli"],
  );
  assert.ok(links.every(([, , at]) => Number(at) === port));
  assert.match(stopped, /<p>2 more, and 1 worktree: run <code>portmates<\/code> to see them all/);
  assert.doesNotMatch(page.body, /<form/);
});

test("ports of stopped projects stay while something runs, or while the last one was unused", async (t) => {
  const apps: App[] = [await startApp(t), await startApp(t), await startApp(t)];
  const free = apps.map(({ port }) => port);
  await Promise.all(apps.map((app) => app.stop()));
  const [other, gone] = free as [number, number, number];
  const { proxy, registry, add, port } = await startProxy(t, { salon: await startApp(t) });
  const at = (publicPort: number) => [{ app: "web", publicPort, privatePort: 1 }];
  add("bakery", 1, { dir: HERE, run: null, ports: at(other), lastRun: ranBefore() });
  add("florist", 1, { dir: "/projects/gone", run: null, ports: at(gone), lastRun: ranBefore() });
  await proxy.sync();
  assert.deepEqual(proxy.ports.sort(), [port, other].sort(), "not that of the missing folder");
  assert.equal(proxy.isWaiting, false);

  const salon = registry.state.checkouts[0] as Checkout;
  Object.assign(salon, { dir: HERE, run: null });
  salon.lastRun = ranBefore({ endedAt: Date.now() - 60_000, idle: true, idleHours: 4 });
  await proxy.sync();
  assert.equal(proxy.anyRunning, false);
  assert.equal(proxy.isWaiting, true);
  assert.deepEqual(proxy.ports.sort(), [port, other].sort());

  // `portmates stop` notes that when nothing runs any more.
  registry.state.portsReleasedAt = Date.now();
  await proxy.sync();
  assert.equal(proxy.isWaiting, false);
  assert.deepEqual(proxy.ports, []);

  // Stopped by a person, or by itself.
  delete registry.state.portsReleasedAt;
  salon.lastRun = ranBefore({ endedAt: Date.now() - 60_000 });
  await proxy.sync();
  assert.deepEqual(proxy.ports, []);
});

test("after a start that failed, the ports stay for another try", async (t) => {
  const setup = await withStopped(t);
  const { visit, press, tools, proxy, registry, port } = setup;
  tools.launch = async () => {
    const startedAt = runs(setup);
    ends(setup, { failed: true, endedAt: startedAt + 1 });
  };
  await proxy.sync();
  const form = formOf(await visit());
  (registry.state.checkouts[0] as Checkout).run = null;
  await press(form);
  await until("it failed", async () => /didn’t start/.test((await visit()).body));
  await proxy.sync();
  assert.deepEqual(proxy.ports, [port]);
  registry.state.portsReleasedAt = Date.now() + 1000;
  await proxy.sync();
  assert.deepEqual(proxy.ports, []);
});

test("a port that only a stopped project wants is left alone until it starts", async (t) => {
  const { proxy, registry, add, log } = await startProxy(t, { salon: await startApp(t) });
  const theirs = await startApp(t);
  const ports = [{ app: "web", publicPort: theirs.port, privatePort: 1 }];
  const bakery = add("bakery", 1, { dir: HERE, run: null, ports, lastRun: ranBefore() });
  await proxy.sync();
  assert.ok(!proxy.ports.includes(theirs.port));
  assert.doesNotMatch(log.join("\n"), /taken/);
  assert.equal((await ask(theirs.port, "/")).body, "ok", "whoever has it isn't disturbed");

  const stored = registry.state.checkouts.find(({ name }) => name === bakery.name) as Checkout;
  stored.run = { pid: 1, startedAt: Date.now() };
  await proxy.sync();
  assert.match(log.join("\n"), /port \d+ is taken by another program/);

  stored.run = null;
  await proxy.sync();
  await theirs.stop();
  stored.run = { pid: 1, startedAt: Date.now() };
  await proxy.sync();
  assert.ok(proxy.ports.includes(theirs.port), "it doesn't wait for the next try");
});
