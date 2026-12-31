import { once } from "node:events";
import * as http from "node:http";
import { type AddressInfo, connect, type Server, type Socket } from "node:net";
import type { TestContext } from "node:test";
import type { Limits } from "../../src/proxy/restarts.ts";
import { ProxyServer } from "../../src/proxy/server.ts";
import type { Plan, StartTools } from "../../src/proxy/starts.ts";
import type { Checkout, Registry, RegistryState } from "../../src/types.ts";
import { freePort } from "../runner/helpers.ts";

export { freePort };

/** A registry in memory. Tests change `state` directly. */
export class FakeRegistry implements Registry {
  state: RegistryState = { version: 1, checkouts: [], defaultName: null };
  async read(): Promise<RegistryState> {
    return structuredClone(this.state);
  }
  async ensure(): Promise<Checkout> {
    throw new Error("not used by the proxy");
  }
  async setRun(name: string, run: Checkout["run"]): Promise<void> {
    const checkout = this.state.checkouts.find((one) => one.name === name);
    if (checkout) checkout.run = run;
  }
  async noteStop(): Promise<void> {}
  async noteExtra(): Promise<void> {}
  async setRestart(): Promise<void> {}
  async setSetup(): Promise<void> {}
  async setWorktreeScript(): Promise<void> {}
  async setInstallInWorktrees(): Promise<void> {}
  async setCleanUp(): Promise<void> {}
  async noteInstalling(): Promise<boolean> {
    return true;
  }
  async noteInstalled(): Promise<void> {}
  async setPort(): Promise<void> {}
  async noteRun(): Promise<void> {}
  async setKeepOn(): Promise<void> {}
  async setAutostart(): Promise<void> {}
  async setIdleHours(): Promise<void> {}
  async releasePorts(): Promise<void> {}
  async setDefault(): Promise<void> {}
  async remove(name: string): Promise<void> {
    this.state.checkouts = this.state.checkouts.filter((one) => one.name !== name);
  }
}

export const isRunning = (checkout: Checkout): boolean => checkout.run !== null;

export interface App {
  port: number;
  server: http.Server;
  /** Everything it received, oldest first. */
  requests: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[];
  sockets: Set<Socket>;
  stop(): Promise<void>;
}

/** A project's own server, on a private port. Without a handler it says "ok". */
export async function startApp(t: TestContext, handler?: http.RequestListener): Promise<App> {
  const requests: App["requests"] = [];
  const server = http.createServer(async (req, res) => {
    const seen = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body: "",
    };
    requests.push(seen);
    if (handler) return handler(req, res);
    for await (const chunk of req) seen.body += chunk;
    res.end("ok");
  });
  const sockets = track(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = async (): Promise<void> => {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  t.after(stop);
  return { port: (server.address() as AddressInfo).port, server, requests, sockets, stop };
}

export function track(server: Server): Set<Socket> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return sockets;
}

/** Tools that start nothing. Tests change them, and look at what was asked of them. */
export interface FakeTools extends StartTools {
  plan: (checkout: Checkout) => Promise<Plan>;
  launched: string[];
}

export function fakeTools(): FakeTools {
  const launched: string[] = [];
  return {
    launched,
    async plan({ name, dir }) {
      const start = { command: ["bun", "run", "dev", name], cwd: dir };
      return { kind: "ready", start: { ...start, from: "last", guessed: false }, main: null };
    },
    async launch({ name }) {
      launched.push(name);
    },
    answers: async () => false,
    isOwnUser: async () => true,
  };
}

export interface Setup {
  tools: FakeTools;
  proxy: ProxyServer;
  registry: FakeRegistry;
  port: number;
  log: string[];
  /** Moves the proxy's clock. */
  clock: { now: number };
  add(name: string, privatePort: number, more?: Partial<Checkout>): Checkout;
}

/** A proxy on one free public port, with the given projects running. */
export async function startProxy(
  t: TestContext,
  projects: Record<string, App>,
  limits: Limits = {},
): Promise<Setup> {
  for (;;) {
    const setup = await tryProxy(await freePort(), projects, limits);
    if (setup.proxy.ports.length > 0 || Object.keys(projects).length === 0) {
      t.after(() => setup.proxy.close());
      return setup;
    }
    // Another test, running at the same time, was given the port in between.
    await setup.proxy.close();
  }
}

async function tryProxy(
  port: number,
  projects: Record<string, App>,
  limits: Limits,
): Promise<Setup> {
  const registry = new FakeRegistry();
  const log: string[] = [];
  const clock = { now: 1_000_000 };
  const tools = fakeTools();
  const add: Setup["add"] = (name, privatePort, more) => {
    const checkout: Checkout = {
      name,
      dir: `/projects/${name}`,
      ports: [{ app: "web", publicPort: port, privatePort }],
      run: { pid: 1, startedAt: 0 },
      ...more,
    };
    registry.state.checkouts.push(checkout);
    return checkout;
  };
  for (const [name, app] of Object.entries(projects)) add(name, app.port);
  const proxy = new ProxyServer({
    registry,
    isRunning,
    log: (message) => log.push(message),
    now: () => clock.now,
    tools,
    limits,
  });
  await proxy.sync();
  return { proxy, registry, port, log, clock, tools, add };
}

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  raw: Buffer;
}

export interface Ask {
  method?: string;
  host?: string;
  headers?: http.OutgoingHttpHeaders | string[];
  body?: string | Buffer;
  address?: string;
}

/** One request on a connection of its own, following nothing. */
export async function ask(port: number, path: string, options: Ask = {}): Promise<Reply> {
  const { method = "GET", host = `localhost:${port}`, headers = {}, body, address } = options;
  const req = http.request({
    host: address ?? "127.0.0.1",
    port,
    path,
    method,
    agent: false,
    headers: Array.isArray(headers) ? headers : { Host: host, ...headers },
  });
  req.end(body);
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  return { status: res.statusCode ?? 0, headers: res.headers, body: raw.toString(), raw };
}

/** Sends bytes as they are and returns all that comes back until the end. */
export async function askRaw(port: number, bytes: string): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  socket.write(bytes, "latin1");
  let reply = "";
  for await (const chunk of socket) reply += (chunk as Buffer).toString("latin1");
  return reply;
}

/** Waits for a condition, checking often. */
export async function until(what: string, condition: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 8000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
