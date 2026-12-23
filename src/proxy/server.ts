import * as http from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { Checkout, Registry } from "../types.ts";
import {
  type ForwardEvents,
  forward,
  forwardUpgrade,
  MAX_HEADER_BYTES,
  type ReadBody,
} from "./forward.ts";
import type { Route } from "./headers.ts";
import { namedOrigin, pathOf, targetOf } from "./hosts.ts";
import { callbackParams, Logins, stateIn, watchForLogins } from "./logins.ts";
import {
  chooserPage,
  listPage,
  noSuchPortPage,
  notAnsweringPage,
  notRunningPage,
  type Page,
  sendPage,
  sendText,
  unknownPage,
} from "./pages.ts";
import { type Project, Projects } from "./projects.ts";

export const HEALTH_PATH = "/health";
export const HEALTH_REPLY = '{"service":"portmates-proxy"}\n';

const MAX_FORM_BYTES = 64 * 1024;
const RETRY_TAKEN_PORT_MS = 5000;

export interface ProxyOptions {
  registry: Registry;
  isRunning: (checkout: Checkout) => boolean;
  /** Gets operational messages: never anything taken from a request. */
  log?: (message: string) => void;
  now?: () => number;
}

export class ProxyServer {
  readonly #projects: Projects;
  readonly #logins: Logins;
  readonly #log: (message: string) => void;
  /** Null while another program holds the port. */
  readonly #ports = new Map<number, { servers: http.Server[] | null; retryAt: number }>();
  readonly #upgraded = new Set<Duplex>();
  #known = new Set<string>();
  #syncing: Promise<void> = Promise.resolve();
  #closed = false;

  constructor({ registry, isRunning, log = () => {}, now }: ProxyOptions) {
    this.#log = log;
    this.#projects = new Projects(registry, isRunning, log);
    this.#logins = new Logins(now);
  }

  /** The public ports it is listening on. */
  get ports(): number[] {
    return [...this.#ports].filter(([, { servers }]) => servers).map(([port]) => port);
  }

  get anyRunning(): boolean {
    return this.#known.size > 0;
  }

  /** Reads the registry, which is what is slow about a first `sync`, but opens no ports yet. */
  prepare(): Promise<void> {
    return this.#projects.refresh();
  }

  /** Reads the registry and opens and closes ports to match. Or goes by what `prepare` read. */
  sync(reread = true): Promise<void> {
    this.#syncing = this.#syncing.then(() => this.#sync(reread));
    return this.#syncing;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#syncing;
    for (const socket of this.#upgraded) socket.destroy();
    await Promise.all(
      [...this.#ports.values()].flatMap(({ servers }) =>
        (servers ?? []).map((server) => {
          const closed = new Promise((resolve) => server.close(resolve));
          server.closeAllConnections();
          return closed;
        }),
      ),
    );
    this.#ports.clear();
  }

  async #sync(reread: boolean): Promise<void> {
    if (this.#closed) return;
    if (reread) await this.#projects.refresh();
    this.#logins.prune();
    const running = this.#projects.running();
    const names = new Set(running.map((project) => project.name));
    for (const name of names) if (!this.#known.has(name)) this.#log(`${name} started`);
    for (const name of this.#known) if (!names.has(name)) this.#log(`${name} stopped`);
    this.#known = names;

    const wanted = new Set(running.flatMap((project) => [...project.ports.keys()]));
    for (const [port, { servers }] of this.#ports) {
      if (wanted.has(port)) continue;
      for (const server of servers ?? []) server.close();
      this.#ports.delete(port);
      if (servers) this.#log(`stopped listening on ${port}`);
    }
    await Promise.all([...wanted].map((port) => this.#open(port)));
  }

  async #open(port: number): Promise<void> {
    const before = this.#ports.get(port);
    if (before && (before.servers || Date.now() < before.retryAt)) return;
    const servers = await this.#listen(port);
    this.#ports.set(port, { servers, retryAt: Date.now() + RETRY_TAKEN_PORT_MS });
    if (servers) this.#log(`listening on ${port}`);
    else if (!before) this.#log(`port ${port} is taken by another program`);
  }

  async #listen(port: number): Promise<http.Server[] | null> {
    // macOS lets us listen on 127.0.0.1 while another server has every interface,
    // which would silently take that server's visitors. So see who answers first.
    const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => accepts(host, port)));
    if (answers.includes(true)) return null;
    const servers: http.Server[] = [];
    for (const host of ["127.0.0.1", "::1"]) {
      const server = this.#server(port);
      const failure = await listen(server, host, port);
      if (failure === null) servers.push(server);
      // A Mac with IPv6 switched off has no ::1; anything else means the port isn't ours.
      else if (failure !== "EADDRNOTAVAIL" && failure !== "EAFNOSUPPORT") {
        for (const opened of servers) opened.close();
        return null;
      }
    }
    return servers.length > 0 ? servers : null;
  }

  #server(port: number): http.Server {
    const server = http.createServer({
      maxHeaderSize: MAX_HEADER_BYTES,
      // Uploads may take as long as they need.
      requestTimeout: 0,
      // "Upgrade: h2c" would open a connection on which nobody checks Host again.
      shouldUpgradeCallback: isWebSocket,
    });
    server.on("request", (req, res) => {
      this.#handle(req, res, port).catch((error) => this.#failed(res, error));
    });
    server.on("upgrade", (req, socket, head) => {
      this.#upgraded.add(socket);
      socket.on("close", () => this.#upgraded.delete(socket));
      socket.on("error", () => socket.destroy());
      const res = new http.ServerResponse(req);
      res.shouldKeepAlive = false;
      res.assignSocket(socket as Socket);
      res.on("finish", () => (socket as Socket).destroySoon());
      this.#handleUpgrade(req, res, socket, head, port).catch((error) => this.#failed(res, error));
    });
    return server;
  }

  #failed(res: http.ServerResponse, error: unknown): void {
    this.#log(`a request failed: ${describeError(error)}`);
    if (res.headersSent) res.destroy();
    else sendText(res, 500, "Portmates could not handle this request.");
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse, port: number): Promise<void> {
    const target = targetOf(req, port);
    if (!target) return sendText(res, 421, "Portmates does not serve this address.");
    const path = pathOf(req);
    if (path === null) return sendText(res, 400, "Portmates only takes requests for a path.");

    if (target.kind === "portmates") return this.#handleOwn(req, res, path);
    if (target.kind === "named") {
      const route = await this.#namedRoute(target.name, port);
      if ("status" in route) sendPage(res, route);
      else this.#forward(req, res, route, path);
      return;
    }

    // `portmates use` and a stopped project count at once here, not a second later.
    await this.#projects.refresh();
    const body = isShortForm(req) ? await readForm(req) : null;
    if (res.destroyed) return;
    const form = body?.complete ? body.start.toString("utf8") : "";
    const callback = callbackParams(path, form);
    if (callback && this.#handleCallback(req, res, port, path, callback, form, body)) return;

    const project = this.#projects.defaultFor(port);
    if (project) this.#forward(req, res, plainRoute(project, port), path, body);
    else sendPage(res, listPage(404, this.#projects.running()));
  }

  /** False if this turns out to be an ordinary request that only looks like a login. */
  #handleCallback(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    port: number,
    path: string,
    params: URLSearchParams,
    form: string,
    body: ReadBody | null,
  ): boolean {
    const states = params.getAll("state");
    const state = states.length === 1 ? (states[0] as string) : "";
    const login = state ? this.#logins.find(state) : null;
    const project = login ? this.#projects.get(login.name) : undefined;

    if (login && project && project.dir === login.dir && project.ports.has(port)) {
      if (!project.running) sendPage(res, notRunningPage(project));
      else if (req.method !== "GET" && req.method !== "POST") {
        // Not the browser arriving, so it doesn't use the login up.
        sendPage(res, chooserPage([project], port, path, null));
      } else {
        this.#logins.use(state);
        if (login.plain) this.#forward(req, res, plainRoute(project, port), path, body);
        else redirect(res, namedOrigin(project.name, port) + path);
      }
      return true;
    }

    // A page posting to its own server, say an address form with "state" and "code".
    // Providers always post from an origin of their own.
    if (req.method === "POST" && req.headers.origin === `http://${req.headers.host}`) return false;
    const resend = req.method === "POST" ? form : null;
    sendPage(res, chooserPage(this.#projects.running(), port, path, resend));
    return true;
  }

  #handleOwn(req: http.IncomingMessage, res: http.ServerResponse, path: string): void {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Portmates only answers GET here.");
    } else if (path === HEALTH_PATH) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(HEALTH_REPLY);
    } else {
      sendPage(res, listPage(path === "/" ? 200 : 404, this.#projects.running()));
    }
  }

  async #handleUpgrade(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    socket: Duplex,
    head: Buffer,
    port: number,
  ): Promise<void> {
    const target = targetOf(req, port);
    if (!target) return sendText(res, 421, "Portmates does not serve this address.");
    const path = pathOf(req);
    // An older Node has no shouldUpgradeCallback, so other upgrades still get here.
    if (path === null || !isWebSocket(req)) {
      return sendText(res, 400, "Portmates only passes on WebSockets.");
    }
    let route: Route | Page;
    if (target.kind === "named") route = await this.#namedRoute(target.name, port);
    else {
      await this.#projects.refresh();
      const project = target.kind === "plain" ? this.#projects.defaultFor(port) : undefined;
      route = project ? plainRoute(project, port) : listPage(404, this.#projects.running());
    }
    if (socket.destroyed) return;
    if ("status" in route) sendPage(res, route);
    else forwardUpgrade(req, res, socket, head, route, path, this.#events(req, res, route));
  }

  async #namedRoute(name: string, port: number): Promise<Route | Page> {
    let project = this.#projects.get(name);
    if (!project?.running || !project.ports.has(port)) {
      // It may have started a moment ago.
      await this.#projects.refresh();
      project = this.#projects.get(name);
    }
    if (!project) return unknownPage(name, this.#projects.running());
    const privatePort = project.ports.get(port);
    if (privatePort === undefined) return noSuchPortPage(project, port);
    if (!project.running) return notRunningPage(project);
    return { project, publicPort: port, privatePort, named: true };
  }

  #forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Route,
    path: string,
    body: ReadBody | null = null,
  ): void {
    forward(req, res, route, path, this.#events(req, res, route), body);
  }

  #events(req: http.IncomingMessage, res: http.ServerResponse, route: Route): ForwardEvents {
    const { project, publicPort, named } = route;
    return {
      onReply: (reply) => {
        watchForLogins(reply, (url) => {
          const state = stateIn(url, project);
          if (state)
            this.#logins.add(state, { name: project.name, dir: project.dir, plain: !named });
        });
      },
      onRefused: () => {
        this.#projects.refresh().then(() => {
          const current = this.#projects.get(project.name) ?? project;
          const page = current.running
            ? notAnsweringPage(current, publicPort, req.method === "GET")
            : notRunningPage(current);
          sendPage(res, page);
        });
      },
    };
  }
}

/** What went wrong and where in our code, leaving out messages: they can quote a request. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as NodeJS.ErrnoException).code ?? error.name;
  const place = /([\w-]+\.[jt]s:\d+)/.exec(
    error.stack?.split("\n    at ").slice(1).join("\n") ?? "",
  );
  return place ? `${code} at ${place[1]}` : code;
}

const plainRoute = (project: Project, port: number): Route => ({
  project,
  publicPort: port,
  privatePort: project.ports.get(port) as number,
  named: false,
});

const isWebSocket = (req: http.IncomingMessage): boolean =>
  req.method === "GET" && req.headers.upgrade?.toLowerCase() === "websocket";

/** 307 keeps the method, so a browser sends a form again as it was. */
function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(307, {
    Location: location,
    "Content-Length": 0,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end();
}

const isShortForm = (req: http.IncomingMessage): boolean =>
  req.method === "POST" &&
  /^application\/x-www-form-urlencoded\b/i.test(req.headers["content-type"] ?? "") &&
  Number(req.headers["content-length"] ?? 0) <= MAX_FORM_BYTES;

/** Reads a form up to the limit. What it read must be passed on with the rest. */
function readForm(req: http.IncomingMessage): Promise<ReadBody> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (complete: boolean): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("close", onClose);
      if (!complete) req.pause();
      resolve({ start: Buffer.concat(chunks), complete });
    };
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_FORM_BYTES) done(false);
    };
    const onEnd = (): void => done(true);
    const onClose = (): void => done(false);
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("close", onClose);
  });
}

function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answer: boolean): void => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(500, () => done(true));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  });
}

/** Null once listening, else the error's code. */
function listen(server: http.Server, host: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.name));
    server.listen({ host, port }, () => resolve(null));
  });
}
