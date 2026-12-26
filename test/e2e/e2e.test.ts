// The real parts together: command line, registry, port hook, proxy and Chrome.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { APP, noChrome, tab, until, world } from "./helpers.ts";

describe("end to end", { concurrency: true }, () => {
  it("project windows: same address, separate logins, uploads and passkeys", {
    skip: noChrome,
  }, async (t) => {
    const w = await world(t);
    await w.register(w.folder("alpha"), w.folder("beta"));
    const site = `http://localhost:${w.port}`;
    await Promise.all(
      ["alpha", "beta"].map(async (name) => {
        const dir = w.folder(name);
        await w.run(dir, name);
        const profile = w.windowOf(name);
        const opened = await w.portmates(dir, "open");
        assert.equal(opened.code, 0, opened.text);

        const page = await tab(profile);
        await page.go(`${site}/login`);
        const seen = await page.shows(/user=(alpha|beta)/);
        assert.equal(seen, `${name} user=${name} host=localhost:${w.port} @ ${site}/me`);
        assert.equal(await page.evaluate("location.origin"), site);
        assert.equal(
          await page.evaluate(`fetch("${w.storage}").then(r => r.text(), e => String(e))`),
          "stored",
        );
        await page.send("WebAuthn.enable");
        await page.send("WebAuthn.addVirtualAuthenticator", {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
          },
        });
        const passkey = `navigator.credentials.create({ publicKey: {
          rp: { id: "localhost", name: "x" }, challenge: new Uint8Array(16),
          user: { id: new Uint8Array(8), name: "a", displayName: "a" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }] } }).then(() => "made", (e) => e.name)`;
        assert.equal(await page.evaluate(passkey), "made");
      }),
    );
  });

  it("named addresses: two overlapping logins in one browser", { skip: noChrome }, async (t) => {
    const w = await world(t);
    await w.register(w.folder("alpha"), w.folder("beta"));
    await Promise.all([
      w.run(w.folder("alpha"), "alpha", "redirect"),
      w.run(w.folder("beta"), "beta", "json"),
    ]);
    const named = (name: string) => `http://${name}.localhost:${w.port}`;
    const list = (await until(
      () =>
        fetch(`http://localhost:${w.port}/`).then(
          (r) => r.text(),
          () => null,
        ),
      "the proxy",
    )) as string;
    assert.match(list, /alpha\.localhost/);

    const profile = w.plainChrome();
    const [alpha, beta] = await Promise.all([tab(profile), tab(profile)]);
    // beta's login has started, and alpha's runs to its end before beta goes on.
    await beta.go(`${named("beta")}/start`);
    await beta.shows(/^beta user=nobody/);
    const next = await beta.evaluate(`fetch("/login").then(r => r.json()).then(j => j.url)`);
    await alpha.go(`${named("alpha")}/login`);
    assert.equal(
      await alpha.shows(/user=alpha/),
      `alpha user=alpha host=localhost:${w.port} @ ${named("alpha")}/me`,
    );
    await beta.go(String(next));
    assert.equal(
      await beta.shows(/user=beta/),
      `beta user=beta host=localhost:${w.port} @ ${named("beta")}/me`,
    );
    await alpha.go(`${named("alpha")}/again`);
    await alpha.shows(/^alpha user=alpha/);
  });

  it("a stopped project starts from its address", { skip: noChrome }, async (t) => {
    const w = await world(t);
    const [alpha, beta] = [w.folder("alpha"), w.folder("beta")];
    await w.register(alpha, beta);
    // Its page leads on to another site, as an app does that wants a sign-in first.
    const server = `require("http").createServer((req, res) => req.url === "/login"
      ? res.writeHead(302, { Location: "${w.storage}/" }).end()
      : res.end("alpha at " + req.url)).listen(${w.port})`;
    writeFileSync(join(alpha, "server.cjs"), server);
    const started = await w.portmates(
      alpha,
      "start",
      "--wait",
      "--",
      process.execPath,
      "server.cjs",
    );
    assert.equal(started.code, 0, started.text);
    await w.run(beta, "beta");
    assert.equal((await w.portmates(alpha, "stop")).code, 0);

    const page = await tab(w.plainChrome());
    const site = `http://alpha.localhost:${w.port}`;
    const press = `document.querySelector("button").click()`;
    await page.go(`${site}/orders?id=1&x=a%20b`);
    await page.shows(/alpha isn’t running\n.*It was stopped (just now|\d seconds ago)\./s);
    await page.evaluate(press);
    await page.shows(/^alpha at \/orders\?id=1&x=a%20b @ /);
    assert.equal(await page.evaluate("location.href"), `${site}/orders?id=1&x=a%20b`);

    assert.equal((await w.portmates(alpha, "stop")).code, 0);
    await page.go(`${site}/login`);
    await page.shows(/alpha isn’t running/);
    await page.evaluate(press);
    await page.shows(/^stored @ /);

    // It ends at once from now on.
    assert.equal((await w.portmates(alpha, "stop")).code, 0);
    writeFileSync(join(alpha, "server.cjs"), `console.error("a secret"); process.exit(3)`);
    await page.go(`${site}/orders`);
    await page.shows(/alpha isn’t running/);
    await page.evaluate(press);
    const failed = String(await page.shows(/alpha didn’t start/));
    assert.match(failed, /It ended with an error after 1 second\. .*portmates output alpha/);
    assert.doesNotMatch(failed, /secret/);
    assert.match((await w.portmates(alpha, "output")).text, /a secret/);
    writeFileSync(join(alpha, "server.cjs"), server);
    await page.evaluate(press);
    await page.shows(/^alpha at \/orders @ /);
  });

  it("daily use: worktrees, use, list, doctor, restart and stop", async (t) => {
    const w = await world(t);
    const main = w.folder("shop");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "x");
    git("worktree", "add", "-q", `${w.root}/fix-ui`);
    await w.register(main, `${w.root}/fix-ui`);

    const [first] = await Promise.all([w.run(main, "main"), w.run(`${w.root}/fix-ui`, "fix")]);
    const ports = w.registry().checkouts.map(({ name, ports }) => [name, ports[0]?.privatePort]);
    assert.deepEqual(ports.map(([name]) => name).sort(), ["shop", "shop-fix-ui"]);
    const read = (host: string, path = "/") =>
      fetch(`http://${host}:${w.port}${path}`).then(
        (r) => r.text(),
        () => "",
      );
    await until(async () => (await read("shop.localhost")).startsWith("main "), "shop");
    assert.match(await read("shop-fix-ui.localhost"), /^fix /);
    assert.match(await read("shop-fix-ui.localhost", "/self"), /^fix /, "a server reaches itself");

    assert.equal((await w.portmates(main, "use", "shop-fix-ui")).code, 0);
    assert.match(await read("localhost"), /^fix /);
    assert.match((await w.portmates(main, "list")).text, /shop-fix-ui/);
    const again = await w.portmates(main, "run", "--", "true");
    assert.notEqual(again.code, 0);
    assert.match(again.text, /already running/);
    const doctor = await w.portmates(main, "doctor");
    assert.doesNotMatch(doctor.text, /shop|Port /, doctor.text);

    first.child.kill("SIGINT");
    await once(first.child, "exit");
    assert.equal(w.registry().checkouts.find(({ name }) => name === "shop")?.run, null);
    assert.match(await read("shop.localhost"), /running/);
    assert.match(await read("shop-fix-ui.localhost"), /^fix /, "the other one is undisturbed");

    await w.run(main, "main again");
    assert.match(await read("shop.localhost"), /^main again /);
    assert.deepEqual(
      w.registry().checkouts.map(({ name, ports }) => [name, ports[0]?.privatePort]),
      ports,
      "private ports are kept",
    );
  });

  it("the dashboard: stops one project, frees a held port, and finishes a stop when quit", async (t) => {
    const w = await world(t);
    await w.register(w.folder("alpha"), w.folder("beta"));
    // Not started through Portmates. The proxy has the port for a moment after
    // `register`, so it tries until the port is its own.
    const hold = `const server = require("http").createServer((_, res) => res.end("outsider"));
      const listen = () => server.listen(${w.port}, "127.0.0.1", () => console.log("mine"));
      server.on("error", () => setTimeout(listen, 50));
      listen();`;
    const holder = spawn(process.execPath, ["-e", hold], {
      cwd: w.root,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const holderEnded = once(holder, "exit");
    t.after(() => holder.kill("SIGKILL"));
    await once(holder.stdout, "data");
    const app = ["run", "--", process.execPath, APP];
    const more = { PUBLIC: String(w.port), PROVIDER: "", LOGIN: "" };
    const alpha = w.start(w.folder("alpha"), app, { ...more, NAME: "alpha" });
    await until(() => w.registry().checkouts.some(({ run }) => run), "alpha to run");
    const beta = w.start(w.folder("beta"), app, { ...more, NAME: "beta" });

    const first = w.dashboard();
    await first.shows(
      /alpha .*Ready[\s\S]*beta .*Ready[\s\S]*Started outside Portmates\n.*Holds the port/,
    );
    first.type("jjjx");
    await first.shows(new RegExp(`Portmates didn’t start it: \\S+, process ${holder.pid}`));
    first.type("y");
    assert.equal((await holderEnded)[1], "SIGTERM");
    await first.shows(new RegExp(`localhost:${w.port} +shows the project list`));
    const at = (name: string) =>
      fetch(`http://${name}.localhost:${w.port}/`).then(
        (r) => r.text(),
        () => "",
      );
    assert.match(await until(() => at("alpha"), "alpha's address"), /alpha/);

    first.type("kkkx");
    await first.shows(/Stop alpha and everything it started\?/);
    // Quitting must not lose the stop that was just confirmed.
    first.type("y");
    first.type("q");
    assert.equal(await first.ended(), 0);
    await until(() => alpha.child.exitCode !== null, "alpha to end");
    assert.equal(beta.child.exitCode, null, "beta goes on");
    assert.match(await at("beta"), /beta/);
  });

  it("the dashboard: starts what ran before, and it outlives the dashboard", async (t) => {
    const w = await world(t);
    const [alpha, beta] = [w.folder("alpha"), w.folder("beta")];
    await w.register(alpha, beta);
    const server = `require("http").createServer((_, res) => res.end("it is alpha"))
      .listen(${w.port}, "127.0.0.1", () => console.log("alpha listens"))`;
    const broken = 'console.error("DATABASE_URL is missing"); process.exit(3)';
    // Each runs in a terminal once, which is what gets remembered.
    assert.equal((await w.portmates(beta, "run", "--", process.execPath, "-e", broken)).code, 3);
    const earlier = w.start(alpha, ["run", "--", process.execPath, "-e", server]);
    await until(() => earlier.output.text.includes(" is ready at "), "alpha to be ready");
    earlier.child.kill("SIGTERM");
    await once(earlier.child, "exit");

    const first = w.dashboard();
    await first.shows(/Nothing is running[\s\S]*› ○ alpha .*Stopped\n.*beta .*Stopped/);
    first.type("\r");
    await first.shows(/› ● alpha .*Ready[\s\S]*started in the background/);
    first.type("j");
    await first.shows(/› ○ beta/);
    first.type("\r");
    await first.shows(/› ✕ beta .*Failed[\s\S]*Ended with an error/);
    first.type("o");
    await first.shows(/^beta output .*Failed[\s\S]*DATABASE_URL is missing/);
    first.type("q");
    assert.equal(await first.ended(), 0);

    const at = () =>
      fetch(`http://alpha.localhost:${w.port}/`).then(
        (r) => r.text(),
        () => "",
      );
    assert.equal(await until(at, "alpha's address"), "it is alpha");
    assert.match((await w.portmates(w.root, "output", "alpha")).text, /^alpha listens$/m);

    const second = w.dashboard();
    await second.shows(/› ● alpha .*Ready/);
    second.type("x");
    await second.shows(/Stop alpha and everything it started\?/);
    second.type("y");
    await second.shows(/Nothing is running[\s\S]*○ alpha .*Stopped/);
    second.type("q");
    assert.equal(await second.ended(), 0);
    assert.equal((await w.portmates(alpha, "start")).code, 0, "and once more, from a script");
    assert.match((await w.portmates(alpha, "stop", "alpha")).text, /Stopped alpha/);
  });

  it("a worktree: its project's port and command, but not its extras; all stop and resume", async (t) => {
    const w = await world(t);
    const shop = w.folder("shop");
    const tree = join(w.root, "codex", "fix-1", "shop");
    const pushes = join(w.root, "pushes");
    const files = {
      "server.js": `require("http").createServer((_, res) => res.end(process.cwd())).listen(${w.port})`,
      "push.js": `require("fs").appendFileSync(${JSON.stringify(pushes)}, process.cwd() + "\\n");
        setInterval(() => {}, 1000)`,
      "package.json": JSON.stringify({ scripts: { dev: "node server.js", push: "node push.js" } }),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(shop, name), text);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: shop,
        stdio: "pipe",
      });
    git("init", "-q");
    // Without portmates.json, as people often leave it.
    git("add", ...Object.keys(files));
    git("commit", "-qm", "first");
    git("worktree", "add", "-q", tree, "-b", "fix-1");
    await w.register(shop, tree);

    const chosen = await w.portmates(shop, "setup", "--start", "dev", "--with", "push");
    assert.equal(chosen.code, 0, chosen.text);
    const started = [
      await w.portmates(shop, "start", "--wait"),
      await w.portmates(tree, "start", "--wait"),
    ];
    for (const [i, name] of ["shop", "shop-fix-1"].entries()) {
      assert.match(started[i]?.text ?? "", new RegExp(`${name} is ready at http://${name}\\.`));
    }
    const at = (name: string) =>
      fetch(`http://${name}.localhost:${w.port}/`).then(
        (r) => r.text(),
        () => "",
      );
    assert.equal(await at("shop"), shop);
    assert.equal(await at("shop-fix-1"), tree);

    const runs = () => w.registry().checkouts.map(({ run }) => run);
    const stopped = await w.portmates(w.root, "stop", "--all");
    assert.equal(stopped.code, 0, stopped.text);
    assert.deepEqual(runs(), [null, null]);
    const resumed = await w.portmates(w.root, "resume");
    assert.equal(resumed.code, 0, resumed.text);
    await until(async () => (await at("shop")) === shop, "shop to be back");
    await until(async () => (await at("shop-fix-1")) === tree, "the worktree to be back");
    const pushed = () => readFileSync(pushes, "utf8");
    await until(
      () => pushed() === `${shop}\n${shop}\n`,
      () => `two pushes, not ${pushed()}`,
    );
    assert.deepEqual(
      runs().map((run) => run?.extras),
      [[{ name: "push", state: "running" }], undefined],
    );
  });
});
