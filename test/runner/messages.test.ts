import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { HEALTH_PATH, HEALTH_REPLY } from "../../src/proxy/server.ts";
import { fetchText, fixture, folder, mapping, run, until } from "./helpers.ts";

const SERVER = fixture("server.cjs");

/** Answers like the real proxy does to its health check, which test/e2e covers. */
async function fakeProxy(t: TestContext, port: number): Promise<void> {
  const server = createHttpServer((request, response) => {
    const { host } = request.headers;
    const ours = request.url === HEALTH_PATH && host === `portmates.localhost:${port}`;
    response.end(ours ? HEALTH_REPLY : "something else");
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  t.after(() => server.close());
}

/** Another program on the public port: this one. */
async function outsider(t: TestContext, port: number): Promise<void> {
  const server = createServer((socket) => {
    socket.on("error", () => {}).end("HTTP/1.1 200 OK\r\n\r\nnot the proxy");
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  t.after(() => server.close());
}

const wontWork = ({ publicPort }: { publicPort: number }): RegExp =>
  new RegExp(
    `http://bakery\\.localhost:${publicPort} won't work: port ${publicPort} is in use by ` +
      // The name only if lsof was quick enough.
      `(\\S+ \\(process ${process.pid}\\)|another program)`,
  );

// Side by side, since these wait for checks that happen now and then.
describe("messages", { concurrency: true }, () => {
  it("says when a server escaped, and lets it run", async (t) => {
    const port = await mapping();
    const cwd = await folder(t, {
      "server.ts": `Bun.serve({ port: ${port.publicPort}, fetch: () => new Response("escaped") });`,
    });
    const project = run(t, { cwd, ports: [port], command: ["bun", "server.ts"] });
    await until("the warning", () => project.stderr.includes(`Put {${port.publicPort}} where`));
    assert.match(project.stderr, new RegExp(`bakery is using port ${port.publicPort} itself`));
    assert.match(project.stderr, /not this one \(bun/);
    assert.doesNotMatch(project.stderr, /is ready/);
    assert.equal(await fetchText(port.publicPort), "escaped");
  });

  it("a placeholder moves a server that isn't Node", async (t) => {
    const port = await mapping();
    const cwd = await folder(t, {
      "server.ts": `Bun.serve({ port: process.argv[2], fetch: () => new Response("moved") });`,
    });
    const command = ["bun", "server.ts", `{${port.publicPort}}`];
    const project = run(t, { cwd, ports: [port], command });
    await fakeProxy(t, port.publicPort);
    await until("the ready message", () => project.stderr.includes("bakery is ready"));
    assert.equal(await fetchText(port.privatePort), "moved");
  });

  it("says when a placeholder names no port of the project, and leaves it alone", async (t) => {
    const cwd = await folder(t);
    const ports = [await mapping("web", 4311), await mapping("admin", 4312)];
    const say = "console.log(process.argv.slice(1).join())";
    const args = ["{4311}", "--port={3000}", "{3000}", "a{12}", "{123456}"];
    const given = ["node", "-e", say, "--", ...args];
    const extra = { name: "x\u001b", command: ["node", "-e", say, "{4312}", "{4313}"] };
    const project = run(t, {
      cwd,
      ports,
      command: given,
      env: { PORTMATES_BACKGROUND: "1", PORTMATES_EXTRAS: JSON.stringify([extra]) },
    });
    await project.result;
    await project.closed;
    const [web, admin] = ports.map(({ privatePort }) => privatePort);
    assert.match(
      project.stdout,
      new RegExp(`^${web},--port=\\{3000\\},\\{3000\\},a\\{12\\},\\{123456\\}$`, "m"),
    );
    const [first = "", config, second] = project.stderr.split("\n");
    assert.match(
      first,
      /^portmates: Its command has \{3000\}, but Portmates only knows port 4311 and 4312\./,
    );
    const apps = { web: { port: 4311 }, admin: { port: 4312 }, app2: { port: 3000 } };
    assert.deepEqual(JSON.parse(config ?? ""), { apps });
    assert.deepEqual(
      [second],
      ["portmates: x?: {4313} isn't one of this project's ports. Did you mean {4311} or {4312}?"],
    );
    assert.equal(project.stderr.match(/isn't one of/g)?.length, 1);
    // As it was typed, so that it means the same next time.
    const start = project.runs.find((record) => record?.start)?.start;
    assert.deepEqual(start, { command: given, cwd, extras: [extra] });

    const waits = {
      ...extra,
      command: ["node", "-e", `${say}; setInterval(() => {}, 1000)`, "{4312}"],
    };
    const beside = run(t, {
      cwd,
      ports,
      command: ["node", "-e", "setInterval(() => {}, 1000)"],
      env: { PORTMATES_BACKGROUND: "1", PORTMATES_EXTRAS: JSON.stringify([waits]) },
    });
    await until("the extra's port", () => beside.stdout.includes(`x? │ ${admin}\n`));
    assert.doesNotMatch(beside.stderr, /isn't one of/);
  });

  it("doesn't blame the project for someone else's server on the public port", async (t) => {
    const port = await mapping();
    let visits = 0;
    const outsider = createServer((socket) => {
      visits += 1;
      socket.on("error", () => {}).end();
    });
    await new Promise<void>((resolve) => outsider.listen(port.publicPort, "127.0.0.1", resolve));
    t.after(() => outsider.close());

    const cwd = await folder(t, {
      "late.cjs": `process.stdin.once("data", () => require(${JSON.stringify(SERVER)}));
        console.log("waiting 1");`,
    });
    const command = ["node", "late.cjs", String(port.publicPort), "own"];
    const project = run(t, { cwd, ports: [port], command });
    await project.number("waiting");
    // Each look at the public port starts with a visit, once the one before is done.
    const before = visits;
    await until("a few looks at the public port", () => visits >= before + 2);
    project.child.stdin?.write("start\n");
    await until("the server", () => fetchText(port.privatePort));
    assert.doesNotMatch(project.stderr, /itself/);
  });

  it("offers the window first, and each named address once the proxy serves it", async (t) => {
    const [web, admin] = [await mapping("web"), await mapping("admin")];
    const node = `node "${SERVER}"`;
    const project = run(t, {
      cwd: await folder(t),
      ports: [web, admin],
      command: ["sh", "-c", `${node} ${web.publicPort} w & ${node} ${admin.publicPort} a`],
    });
    const line = ({ app, publicPort }: typeof web) =>
      `bakery (${app}) is ready at http://bakery.localhost:${publicPort}`;
    await until("the open command", () => project.stderr.includes("portmates open bakery"));
    assert.doesNotMatch(project.stderr, /localhost/, "the proxy isn't there yet");
    await Promise.all([fakeProxy(t, web.publicPort), fakeProxy(t, admin.publicPort)]);
    await until("both addresses", () =>
      [web, admin].every((app) => project.stderr.includes(line(app))),
    );
    assert.equal(project.stderr.split("portmates open bakery").length, 2, "said once");
  });

  it("names a program that has the public port before the command starts", async (t) => {
    const port = await mapping();
    await outsider(t, port.publicPort);
    const command = ["node", SERVER, String(port.publicPort), "own"];
    const project = run(t, { cwd: await folder(t), ports: [port], command });
    await project.number("own");
    assert.match(project.stderr, wontWork(port));
    assert.match(project.stderr, /portmates open bakery/);
    assert.equal(await fetchText(port.privatePort), "own", "the project runs all the same");
  });

  it("names a program that takes the public port later", async (t) => {
    const port = await mapping();
    const command = ["node", SERVER, String(port.publicPort), "own"];
    const project = run(t, { cwd: await folder(t), ports: [port], command });
    await project.number("own");
    await outsider(t, port.publicPort);
    await until("the warning", () => wontWork(port).test(project.stderr));
    assert.doesNotMatch(project.stderr, /is ready/);
    project.child.kill("SIGINT");
    await project.closed;
    assert.equal(project.stderr.split("won't work").length, 2, "said once, outside a terminal");
  });
});
