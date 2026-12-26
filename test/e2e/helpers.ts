import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { RegistryState } from "../../src/types.ts";
import { Screen } from "../dashboard/screen.ts";
import { removeFolder } from "../remove.ts";
import { quit } from "../window/helpers.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
export const APP = fileURLToPath(new URL("fixtures/app.mjs", import.meta.url));
export const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const noChrome = existsSync(CHROME) ? false : "Google Chrome is not installed";

export async function until<T>(
  look: () => T | Promise<T>,
  what: string | (() => string),
): Promise<NonNullable<Awaited<T>>> {
  // Long, for a slow Mac that also runs the other tests. It only counts when something is wrong.
  const deadline = Date.now() + 30_000;
  for (;;) {
    const found = await look();
    if (found) return found as NonNullable<Awaited<T>>;
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Ports for this test alone, also when several copies of the suite run. Each test
 * has its own registry, and those would all hand out the same private ports. The
 * lock is macOS's O_EXLOCK, so it ends with the process, however that ends.
 */
function reservePorts(): { port: number; privatePorts: number[]; lock: number } {
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | 0x20;
  for (let slot = 0; slot < 50; slot++) {
    try {
      const lock = openSync(join(tmpdir(), `portmates-e2e-${slot}.lock`), flags, 0o600);
      const first = 42_500 + slot * 10;
      const privatePorts = Array.from({ length: 10 }, (_, index) => first + index);
      return { port: 43_500 + slot, privatePorts, lock };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
  }
  throw new Error("Every range of test ports is in use");
}

/** Everything one test needs: a home, folders, a login provider and file storage. */
export async function world(t: TestContext) {
  const { port, privatePorts, lock: reserved } = reservePorts();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "portmates e2e-")));
  const home = join(root, "home");
  const chrome = join(root, "chrome");
  writeFileSync(
    chrome,
    `#!/bin/sh\nexec "${CHROME}" --headless=new --remote-debugging-port=0 "$@"\n`,
  );
  chmodSync(chrome, 0o755);
  const env = { ...process.env, PORTMATES_HOME: home, PORTMATES_CHROME: chrome };
  const children: ChildProcess[] = [];
  const profiles: string[] = [];
  /** What must end even when the cleanup before it fails. If not, this file's tests never end. */
  const last: (() => unknown)[] = [];

  t.after(async () => {
    try {
      await cleanUp();
    } finally {
      for (const end of last) await end();
    }
  });
  const cleanUp = async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    // Those in the background aren't children of this test.
    if (existsSync(join(home, "registry.json"))) {
      for (const { name, run } of registry().checkouts) {
        if (run?.background) await portmates(root, "stop", name);
      }
    }
    await Promise.all(profiles.map((dir) => quit(dir)));
    const lock = join(home, "proxy.lock");
    const status = existsSync(lock) ? readFileSync(lock, "utf8") : "";
    if (status) {
      const { pid } = JSON.parse(status) as { pid: number };
      process.kill(pid, "SIGTERM");
      await until(() => readFileSync(lock, "utf8") === "", "the proxy to stop");
    }
    await removeFolder(root);
  };
  last.push(() => closeSync(reserved));

  const serve = async (handler: (req: IncomingMessage, res: ServerResponse) => void) => {
    const server = createServer(handler).listen(0, "127.0.0.1");
    await once(server, "listening");
    last.push(() => {
      server.close();
      server.closeAllConnections();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  // Like a real provider, it accepts exactly the one address registered with it.
  const registered = `http://localhost:${port}/api/auth/callback`;
  const codes = new Set<string>();
  const provider = await serve((req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? "/", "http://provider");
    if (searchParams.get("redirect_uri") !== registered) {
      res.writeHead(400).end("redirect_uri_mismatch");
    } else if (pathname === "/authorize") {
      const code = `code-${codes.size}-${Math.random()}`;
      codes.add(code);
      const state = searchParams.get("state") ?? "";
      res.writeHead(302, { Location: `${registered}?${new URLSearchParams({ code, state })}` });
      res.end();
    } else res.writeHead(codes.has(searchParams.get("code") ?? "") ? 200 : 400).end();
  });
  // Storage with a CORS rule for http://localhost:<port> only.
  const storage = await serve((req, res) => {
    const allowed = `http://localhost:${port}`;
    if (req.headers.origin === allowed) res.setHeader("Access-Control-Allow-Origin", allowed);
    res.end("stored");
  });

  const folder = (name: string): string => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "portmates.json"), JSON.stringify({ apps: { web: { port } } }));
    return dir;
  };

  const start = (dir: string, args: string[], more: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], {
      cwd: dir,
      env: { ...env, ...more },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    const output = { text: "" };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        output.text += chunk;
      });
    }
    return { child, output };
  };

  /** Runs a command to its end. */
  const portmates = async (dir: string, ...args: string[]) => {
    const { child, output } = start(dir, args);
    const [code] = await once(child, "close");
    return { code: code as number, text: output.text };
  };

  /** Registers folders the usual way, then moves them to this test's private ports. */
  const register = async (...dirs: string[]): Promise<void> => {
    for (const dir of dirs) {
      // Another test may have the port it is given first. The record is made all the same.
      const { text } = await portmates(dir, "run", "--", "true");
      if (!registry().checkouts.some((checkout) => checkout.dir === dir)) throw new Error(text);
    }
    const state = registry();
    for (const checkout of state.checkouts) {
      for (const mapping of checkout.ports) mapping.privatePort = privatePorts.shift() as number;
      // Only registering it, so there is nothing to start again.
      delete checkout.lastRun;
    }
    writeFileSync(join(home, "registry.json"), JSON.stringify(state));
  };

  /** Starts a project's server and waits until Portmates says it is ready. */
  const run = async (dir: string, name: string, login = "redirect") => {
    const project = start(dir, ["run", "--", process.execPath, APP], {
      NAME: name,
      PUBLIC: String(port),
      PROVIDER: provider,
      LOGIN: login,
    });
    await until(
      () => project.output.text.includes(" is ready at "),
      () => `${name} to be ready; it says ${project.output.text}`,
    );
    return project;
  };

  /** Opens the dashboard in a real terminal, the same way as test/dashboard/terminal.test.ts. */
  const dashboard = () => {
    const shell = `stty rows 24 cols 100; "$@"; echo "exit $?"`;
    const child = spawn(
      "/bin/sh",
      ["-c", `cat | /usr/bin/script -q /dev/null /bin/sh -c "$0" sh "$@"`, shell].concat(
        process.execPath,
        "--no-warnings",
        CLI,
      ),
      { cwd: root, env: { ...env, TERM: "xterm-256color" } },
    );
    const closed = once(child, "exit");
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    const screen = (): string => {
      const shown = new Screen(100, 24);
      // Up to the last whole drawing: the rest may still be on its way.
      const end = output.lastIndexOf("\x1b[?2026l");
      shown.write(output.slice(output.indexOf("\x1b[?1049h"), Math.max(end, 0)));
      return shown.text();
    };
    last.push(async () => {
      if (child.exitCode !== null) return;
      child.stdin.write("\x03\x03");
      child.stdin.end();
      await closed;
    });
    return {
      type: (text: string) => child.stdin.write(text),
      shows: (pattern: RegExp) =>
        until(
          () => pattern.test(screen()),
          () => `the dashboard to show ${pattern}; it shows\n${screen()}`,
        ),
      /** Resolves with the exit code, once it has given the terminal back. */
      async ended(): Promise<number> {
        const code = await until(
          () => /exit (\d+)\r/.exec(output.split("\x1b[?1049l")[1] ?? "")?.[1],
          () => `the dashboard to end; it wrote ${JSON.stringify(output.slice(-300))}`,
        );
        child.stdin.end();
        await closed;
        return Number(code);
      },
    };
  };

  const registry = (): RegistryState =>
    JSON.parse(readFileSync(join(home, "registry.json"), "utf8")) as RegistryState;

  /** The profile folder of a project window, whose Chrome is stopped after the test. */
  const windowOf = (name: string): string => {
    const dir = join(home, "profiles", name);
    profiles.push(dir);
    return dir;
  };

  /** An ordinary Chrome that knows nothing about Portmates. */
  const plainChrome = (): string => {
    const dir = join(root, "plain chrome");
    profiles.push(dir);
    const args = [`--user-data-dir=${dir}`, "--no-first-run", "about:blank"];
    spawn(chrome, args, { stdio: "ignore", detached: true }).unref();
    return dir;
  };

  return {
    root,
    port,
    env,
    storage,
    folder,
    register,
    start,
    portmates,
    run,
    dashboard,
    registry,
    windowOf,
    plainChrome,
  };
}

/** Drives one tab of the Chrome that has this profile open. */
export async function tab(profile: string) {
  const file = join(profile, "DevToolsActivePort");
  const port = await until(
    () => existsSync(file) && readFileSync(file, "utf8").split("\n")[0],
    "Chrome to start",
  );
  const base = `http://127.0.0.1:${port}/json`;
  const target = (await until(
    () =>
      fetch(`${base}/new?about:blank`, { method: "PUT" }).then(
        (r) => r.json(),
        () => null,
      ),
    "a tab",
  )) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let last = 0;
  const waiting = new Map<number, (result: Record<string, unknown>) => void>();
  socket.addEventListener("message", ({ data }) => {
    const { id, result } = JSON.parse(String(data));
    waiting.get(id)?.(result ?? {});
  });
  const send = (method: string, params = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      waiting.set(++last, resolve);
      socket.send(JSON.stringify({ id: last, method, params }));
    });
  const evaluate = async (expression: string): Promise<unknown> => {
    const reply = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    return (reply.result as { value?: unknown } | undefined)?.value;
  };
  return {
    send,
    evaluate,
    go: (url: string) => send("Page.navigate", { url }),
    /** Waits until the page's text and address match. */
    shows: (pattern: RegExp) => {
      let seen = "";
      return until(
        async () => {
          seen = String(await evaluate("document.body?.innerText + ' @ ' + location.href"));
          return pattern.test(seen) && seen;
        },
        () => `the page to show ${pattern}; it shows ${seen}`,
      );
    },
  };
}
