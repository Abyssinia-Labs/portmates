// A project that listens on another port than Portmates expects, and what must not look like one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { constants, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { scriptsIn, watchElsewhere } from "../../src/other-ports.ts";
import { commandLines, cpuTimes, listProcesses, type ProcessInfo } from "../../src/processes.ts";
import type { Checkout, PortMapping } from "../../src/types.ts";
import { folder, freePort, mapping, run, until } from "./helpers.ts";

const WAITS = "setInterval(() => {}, 1000);";
/** Listens and answers every request with this status, headers and text. */
const answering = (port: number, status: number, headers: Record<string, string>, text = "hello") =>
  `require("node:http").createServer((request, response) => {
    response.writeHead(${status}, ${JSON.stringify(headers)});
    response.end(${JSON.stringify(text)});
  }).listen(${port}, () => console.log("listening"));`;
const HTML = { "content-type": "text/html" };
const TEXT = { "content-type": "text/plain" };
const DATA = { "content-type": "application/json" };
const page = (port: number) => answering(port, 200, HTML);
const redirect = (port: number) => answering(port, 302, { location: "/welcome" });

const checkoutOf = (ports: PortMapping[]): Checkout => ({
  name: "bakery",
  dir: "/nowhere",
  ports,
  run: null,
});

/** Starts each script in a process of its own, and waits until those that listen do. */
async function start(t: TestContext, scripts: string[]): Promise<number[]> {
  return Promise.all(
    scripts.map(async (script) => {
      const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
      t.after(() => child.kill("SIGKILL"));
      let output = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (chunk) => {
          output += chunk;
        });
      }
      if (script.includes("listening")) {
        await until("a server", () => output.includes("listening"));
      }
      return child.pid as number;
    }),
  );
}

interface Watching {
  /** Each answer it gave, in order. */
  answers: number[][];
  /** Resolves after this many more looks at the processes. */
  looks(count: number): Promise<unknown>;
  finished: Promise<unknown>;
}

/** Watches these processes, quickly. By default they never use any CPU time. */
function watching(
  t: TestContext,
  ports: PortMapping[],
  pids: number[],
  { unsure = 60_000, cpu = () => 0 }: { unsure?: number; cpu?: () => number } = {},
): Watching {
  const end = new AbortController();
  t.after(() => end.abort());
  const answers: number[][] = [];
  let looked = 0;
  const finished = watchElsewhere(
    {
      checkout: checkoutOf(ports),
      processes: async (): Promise<ProcessInfo[]> => {
        looked += 1;
        return (await listProcesses()).filter(({ pid }) => pids.includes(pid));
      },
      cpuTimes: async (asked) => new Map(asked.map((pid) => [pid, cpu()])),
      onChange: (found) => answers.push(found),
      commandLines,
      timing: { look: 20, unsure, unsureQuiet: 0 },
    },
    end.signal,
  ).catch(() => {});
  return {
    answers,
    finished,
    looks: (count) => {
      const enough = looked + count;
      return until("more looks", () => looked >= enough);
    },
  };
}

describe("another port", { concurrency: true }, () => {
  it("is explained within 10 seconds, and noted", async (t) => {
    const port = await freePort();
    const dir = await folder(t);
    const web = await mapping();
    const began = performance.now();
    const project = run(t, {
      cwd: dir,
      ports: [web],
      command: ["node", "-e", page(port)],
    });
    await until("the explanation", () => project.stderr.includes("start it again."));
    assert.ok(performance.now() - began < 10_000);
    await until("the note", () => project.elsewhere.length > 0);
    assert.deepEqual(project.elsewhere, [[port]]);
    assert.match(project.stderr, new RegExp(`port ${web.publicPort}, .* on ${port}\\.$`, "m"));
    assert.match(project.stderr, new RegExp(`^portmates setup bakery --port ${port}$`, "m"));
  });

  it("doesn't count when only an extra listens there", async (t) => {
    const port = await freePort();
    const own = await freePort();
    const project = run(t, {
      cwd: await folder(t),
      ports: [await mapping()],
      command: ["node", "-e", page(own)],
      env: {
        PORTMATES_EXTRAS: JSON.stringify([{ name: "docs", command: ["node", "-e", page(port)] }]),
        PORTMATES_BACKGROUND: "1",
      },
    });
    await until("the note", () => project.elsewhere.length > 0);
    assert.deepEqual(project.elsewhere, [[own]]);
  });

  it("is taken back once the project answers where it should", async (t) => {
    const port = await freePort();
    const web = await mapping();
    const pids = await start(t, [page(port)]);
    const watch = watching(t, [web], pids);
    await until("an answer", () => watch.answers.length > 0);
    await start(t, [page(web.privatePort)]);
    await watch.finished;
    assert.deepEqual(watch.answers, [[port], []]);
  });

  it("isn't claimed for what is no app", async (t) => {
    const pids = await start(t, [
      answering(await freePort(), 426, TEXT, "Upgrade Required"),
      answering(await freePort(), 404, {}),
      // Backends and APIs, also those that say so with a page, as Express does.
      answering(await freePort(), 200, TEXT, "This deployment is running."),
      answering(await freePort(), 200, DATA, "{}"),
      answering(await freePort(), 401, DATA, "{}"),
      answering(await freePort(), 404, HTML, "<pre>Cannot GET /</pre>"),
      `require("node:inspector").open(${await freePort()}, "127.0.0.1"); console.log("listening"); ${WAITS}`,
      // As Chrome does with --remote-debugging-port, which has a page at "/" too.
      answering(await freePort(), 200, HTML, '{"webSocketDebuggerUrl":"ws://localhost/x"}'),
      `require("node:net").createServer((socket) => socket.end("+OK\\r\\n"))
        .listen(${await freePort()}, () => console.log("listening"));`,
      // Any free port, as helpers of dev servers ask for.
      page(0),
    ]);
    const watch = watching(t, [await mapping()], pids, { unsure: 0 });
    await watch.looks(8);
    assert.deepEqual(watch.answers, []);
  });

  it("waits while another program may still become the app", async (t) => {
    const port = await freePort();
    const pids = await start(t, [page(port), WAITS]);
    const patient = watching(t, [await mapping()], pids);
    const done = watching(t, [await mapping()], pids, { unsure: 0 });
    await until("an answer", () => done.answers.length > 0);
    assert.deepEqual(done.answers, [[port]]);
    await patient.looks(5);
    assert.deepEqual(patient.answers, []);
  });

  it("doesn't wait for the helpers of a server that listens itself", async (t) => {
    const port = await freePort();
    // Like wrangler: its own port, the app in a second process, and a compiler beside that.
    const [parent = 0] = await start(t, [
      `const { spawn } = require("node:child_process");
      for (const script of ${JSON.stringify([page(port), WAITS])}) {
        spawn(process.execPath, ["-e", script], { stdio: "inherit" });
      }
      require("node:net").createServer().listen(0, "127.0.0.1");`,
    ]);
    const family = await until("its children", async () => {
      const own = (await listProcesses()).filter((one) => one.parent === parent);
      return own.length === 2 ? own.map(({ pid }) => pid) : null;
    });
    t.after(() => {
      for (const pid of family) process.kill(pid, "SIGKILL");
    });
    const watch = watching(t, [await mapping()], [parent, ...family]);
    await until("an answer", () => watch.answers.length > 0);
    assert.deepEqual(watch.answers, [[port]]);
  });

  it("isn't a local backend that is up long before the app", async (t) => {
    const web = await mapping();
    const backend = await freePort();
    // Like `dev:local` scripts: a backend, then a wait for the network, then the app.
    const dir = await folder(t, {
      "backend.cjs": `require("node:http").createServer((request, response) => {
        response.setHeader("content-type", "text/plain");
        response.end("This deployment is running.");
        if (request.url === "/") process.send("asked");
      }).listen(${backend});`,
      "app.cjs": page(web.publicPort),
      "dev-local.cjs": `const { fork } = require("node:child_process");
        let asked = 0;
        // Only once Portmates has had two reasons to call the backend the app.
        fork("backend.cjs").on("message", () => {
          if (++asked === 2) fork("app.cjs");
        });`,
    });
    const project = run(t, { cwd: dir, ports: [web], command: ["node", "dev-local.cjs"] });
    await until("the app", () => project.stdout.includes("listening"), 30_000);
    assert.deepEqual(project.elsewhere, []);
    assert.doesNotMatch(project.stderr, /doesn't answer/);
  });

  it("isn't a known backend, nor what belongs to one, even with a page", async (t) => {
    const program = join(await folder(t), "convex-local-backend");
    // A clone, which takes no time or space. Through a link, ps would say "node".
    await copyFile(process.execPath, program, constants.COPYFILE_FICLONE);
    // As `convex dev` does: the backend is its child, and the dashboard its own.
    const [cli = 0] = await start(t, [
      `require("node:child_process")
        .spawn(${JSON.stringify(program)}, ["-e", ${JSON.stringify(page(await freePort()))}])
        .stdout.once("data", () => { ${page(await freePort())} });`,
    ]);
    const backend = await until("the backend", async () =>
      (await listProcesses()).find(({ parent }) => parent === cli),
    );
    t.after(() => process.kill(backend.pid, "SIGKILL"));
    const watch = watching(t, [await mapping()], [cli, backend.pid], { unsure: 0 });
    await watch.looks(8);
    assert.deepEqual(watch.answers, []);
  });

  it("waits while a script that started a server may start the app too", async (t) => {
    const port = await freePort();
    const dir = await folder(t, {
      "server.cjs": page(port),
      "dev.cjs": `require("node:child_process").fork(__dirname + "/server.cjs");`,
    });
    const script = spawn(process.execPath, [join(dir, "dev.cjs")]);
    t.after(() => script.kill("SIGKILL"));
    await new Promise((resolve) => script.stdout.once("data", resolve));
    const server = await until("its server", async () =>
      (await listProcesses()).find(({ parent }) => parent === script.pid),
    );
    t.after(() => process.kill(server.pid, "SIGKILL"));
    const pids = [script.pid as number, server.pid];
    const patient = watching(t, [await mapping()], pids);
    const done = watching(t, [await mapping()], pids, { unsure: 0 });
    await until("an answer", () => done.answers.length > 0);
    assert.deepEqual(done.answers, [[port]]);
    await patient.looks(5);
    assert.deepEqual(patient.answers, []);
  });

  it("waits while the project is busy", async (t) => {
    const port = await freePort();
    const pids = await start(t, [page(port)]);
    let used = 0;
    let isBusy = true;
    const watch = watching(t, [await mapping()], pids, {
      cpu: () => {
        if (isBusy) used += 1_000;
        return used;
      },
    });
    await watch.looks(6);
    assert.deepEqual(watch.answers, []);
    isBusy = false;
    await until("an answer", () => watch.answers.length > 0);
    assert.deepEqual(watch.answers, [[port]]);
  });

  it("needs a page when another app of the project is in its place", async (t) => {
    const [api, admin] = [await freePort(), await freePort()];
    const web = await mapping();
    const pids = await start(t, [page(web.privatePort), redirect(api)]);
    const both = [web, await mapping("admin")];
    const quiet = watching(t, both, pids, { unsure: 0 });
    await quiet.looks(5);
    assert.deepEqual(quiet.answers, []);
    const more = [...pids, ...(await start(t, [page(admin)]))];
    const watch = watching(t, both, more, { unsure: 0 });
    await until("an answer", () => watch.answers.length > 0);
    assert.deepEqual(watch.answers, [[admin]]);
  });

  it("names the one with a page first", async (t) => {
    const [one, other] = [await freePort(), await freePort()].sort((a, b) => a - b) as [
      number,
      number,
    ];
    const pids = await start(t, [redirect(one), page(other)]);
    const watch = watching(t, [await mapping()], pids, { unsure: 0 });
    await until("an answer", () => watch.answers.length > 0);
    assert.deepEqual(watch.answers.at(-1), [other, one]);
  });
});

it("tells a script of the project from what only passes a command on", () => {
  for (const [line, scripts] of [
    ["bun run scripts/dev-local.ts", ["scripts/dev-local.ts"]],
    ["node --watch ./server.mjs --port 1", ["./server.mjs"]],
    ["/usr/bin/python3 manage.py runserver", ["manage.py"]],
    ["/bin/bash -e bin/dev all", ["bin/dev"]],
    ["npm run dev", []],
    ["sh -c node scripts/dev.ts && vite", []],
    ["bash -lc ./dev.sh", []],
    ["node /code/shop/node_modules/vite/bin/vite.js", []],
    ["node /code/shop/.yarn/releases/yarn-4.5.0.cjs dev", []],
    ["", []],
  ] as const) {
    assert.deepEqual(scriptsIn(line), scripts, line);
  }
});

it("tells how much CPU time a process used", async (t) => {
  const pids = await start(t, [
    WAITS,
    `while (process.cpuUsage().user < 500_000); console.log("listening"); ${WAITS}`,
  ]);
  const times = await cpuTimes(pids);
  const [idle = 0, busy = 0] = pids.map((pid) => times.get(pid));
  assert.ok(busy >= 300 && busy < 60_000, `${busy} ms`);
  assert.ok(idle < busy, `${idle} ms`);
  assert.deepEqual(await cpuTimes([99_999_999]), new Map());
});
