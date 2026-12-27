import * as http from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isInstalling, wasIdle } from "../registry.ts";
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
  type Page,
  type Stopped,
  sendPage,
  sendText,
  unknownPage,
} from "./pages.ts";
import { isThere, type Project, Projects } from "./projects.ts";
import { failedAttempt, hasBody, type Limits, Restarts, sayRestarting } from "./restarts.ts";
import {
  type Asked,
  cantStartPage,
  installingPage,
  notRunningPage,
  refusedPage,
  restartingPage,
  runningPage,
  START_PATH,
  startingPage,
  stoppedPage,
} from "./start-pages.ts";
import { type Attempt, type Plan, Starts, type StartTools, startTools } from "./starts.ts";
import { Tokens } from "./tokens.ts";

export const HEALTH_PATH = "/health";
export const HEALTH_REPLY = '{"service":"portmates-proxy"}\n';

const MAX_FORM_BYTES = 64 * 1024;
const RETRY_TAKEN_PORT_MS = 5000;
/** For a port that no running project needs, so that a server there can be restarted in peace. */
const RETRY_SPARE_PORT_MS = 60_000;
/** How long a project that doesn't answer is still starting, as in the dashboard. */
const STARTING_MS = 60_000;
/** How many stopped projects the list names. */
const STOPPED_LISTED = 3;

export interface ProxyOptions {
  registry: Registry;
  isRunning: (checkout: Checkout) => boolean;
  /** Gets operational messages: never anything taken from a request. */
  log?: (message: string) => void;
  now?: () => number;
  /** What starts a stopped project from the button on its page. */
  tools?: StartTools;
  /** For what waits while a project restarts. */
  limits?: Limits;
}

interface Port {
  /** Null while another program holds the port. */
  servers: http.Server[] | null;
  retryAt: number;
  /** A running project has it, as opposed to only stopped ones. */
  isNeeded: boolean;
}

export class ProxyServer {
  readonly #projects: Projects;
  readonly #logins: Logins;
  readonly #log: (message: string) => void;
  readonly #tools: StartTools;
  readonly #tokens: Tokens;
  readonly #starts: Starts;
  readonly #restarts: Restarts;
  readonly #ports = new Map<number, Port>();
  readonly #upgraded = new Set<Duplex>();
  #known = new Set<string>();
  #isWaiting = false;
  #syncing: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: ProxyOptions) {
    const { registry, isRunning, log = () => {}, now, tools = startTools(registry) } = options;
    this.#log = log;
    this.#tools = tools;
    this.#tokens = new Tokens(now);
    this.#starts = new Starts({ registry, isRunning, tools });
    this.#projects = new Projects(registry, isRunning, log);
    this.#restarts = new Restarts(this.#projects, options.limits);
    this.#logins = new Logins(now);
  }

  /** The public ports it is listening on. */
  get ports(): number[] {
    return [...this.#ports].filter(([, { servers }]) => servers).map(([port]) => port);
  }

  get anyRunning(): boolean {
    return this.#known.size > 0;
  }

  /**
   * Nothing runs, but the ports stay, so that a project can be started from its address: the
   * last one was stopped because nobody used it, or a start from its page or a restart came to
   * nothing.
   */
  get isWaiting(): boolean {
    return this.#isWaiting && this.ports.length > 0;
  }

  /** How many requests wait for a project that restarts. */
  get waiting(): number {
    return this.#restarts.waiting;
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
    this.#starts.close();
    this.#restarts.close();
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

    const last = this.#projects.lastEnded()?.checkout;
    this.#isWaiting =
      running.length === 0 &&
      (this.#starts.anyUnderWay ||
        (last !== undefined && (wasIdle(last) || this.#attempt(last) !== null)));
    const needed = new Set(running.flatMap((project) => [...project.ports.keys()]));
    const spare = running.length > 0 || this.#isWaiting ? await this.#projects.stoppedPorts() : [];
    const wanted = new Set([...needed, ...spare]);
    for (const [port, { servers }] of this.#ports) {
      if (wanted.has(port)) continue;
      for (const server of servers ?? []) server.close();
      this.#ports.delete(port);
      if (servers) this.#log(`stopped listening on ${port}`);
    }
    await Promise.all([...wanted].map((port) => this.#open(port, needed.has(port))));
  }

  async #open(port: number, isNeeded: boolean): Promise<void> {
    const before = this.#ports.get(port);
    // A project that starts there can't wait until a spare port is tried again.
    const isNew = isNeeded && !before?.isNeeded;
    if (before && (before.servers || (!isNew && Date.now() < before.retryAt))) {
      before.isNeeded = isNeeded;
      return;
    }
    const servers = await this.#listen(port);
    const pause = isNeeded ? RETRY_TAKEN_PORT_MS : RETRY_SPARE_PORT_MS;
    this.#ports.set(port, { servers, retryAt: Date.now() + pause, isNeeded });
    if (servers) this.#log(`listening on ${port}`);
    // Nothing is wrong while only stopped projects would have it.
    else if (isNew) this.#log(`port ${port} is taken by another program`);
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
      if (isStartPath(path)) return this.#handleStart(req, res, target.name, port);
      const route = await this.#namedRoute(req, target.name, port, path);
      if ("status" in route) sendPage(res, route);
      else this.#forward(req, res, route, path);
      return;
    }

    // `portmates use` and a stopped project count at once here, not a second later.
    await this.#projects.refresh();
    const body = isShortForm(req) && !this.#isToWait(req, port) ? await readForm(req) : null;
    if (res.destroyed) return;
    const form = body?.complete ? body.start.toString("utf8") : "";
    const callback = callbackParams(path, form);
    if (callback && (await this.#handleCallback(req, res, port, path, callback, form, body)))
      return;

    const project = this.#projects.defaultFor(port);
    if (project) this.#forward(req, res, plainRoute(project, port), path, body);
    else sendPage(res, await this.#list(404));
  }

  /** A form from the page of a project that restarts, which can only be meant for that one. */
  #isToWait({ headers }: http.IncomingMessage, port: number): boolean {
    const project = this.#projects.defaultFor(port);
    const isOwn = headers.origin === `http://${headers.host}`;
    return isOwn && project !== undefined && this.#restarts.concerns(project, port);
  }

  /** The projects that run, and the stopped ones that somebody may want to start. */
  async #list(status: number): Promise<Page> {
    const all = this.#projects.stopped();
    const there = await Promise.all(all.map(isThere));
    const stopped = all.filter((_, i) => there[i]);
    const own = stopped.filter(({ checkout }) => checkout.mainDir === undefined);
    // Where another program has the port, the address would lead to that.
    const isOurs = ([port]: [number, number]) => Boolean(this.#ports.get(port)?.servers);
    const recent = own
      .map((project) => ({ ...project, ports: new Map([...project.ports].filter(isOurs)) }))
      .filter(({ ports }) => ports.size > 0)
      .slice(0, STOPPED_LISTED);
    const found: Stopped = {
      recent,
      more: own.length - recent.length,
      worktrees: stopped.length - own.length,
    };
    return listPage(status, this.#projects.running(), found);
  }

  /** False if this turns out to be an ordinary request that only looks like a login. */
  async #handleCallback(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    port: number,
    path: string,
    params: URLSearchParams,
    form: string,
    body: ReadBody | null,
  ): Promise<boolean> {
    const states = params.getAll("state");
    const state = states.length === 1 ? (states[0] as string) : "";
    const login = state ? this.#logins.find(state) : null;
    const project = login ? this.#projects.get(login.name) : undefined;

    if (login && project && project.dir === login.dir && project.ports.has(port)) {
      if (!project.running) sendPage(res, notRunningPage(project, port));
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
    const running = this.#projects.running();
    const isAnyHere = running.some((project) => project.ports.has(port));
    sendPage(res, isAnyHere ? chooserPage(running, port, path, resend) : await this.#list(404));
    return true;
  }

  async #handleOwn(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    path: string,
  ): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Portmates only answers GET here.");
    } else if (path === HEALTH_PATH) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(HEALTH_REPLY);
    } else {
      sendPage(res, await this.#list(path === "/" ? 200 : 404));
    }
  }

  /**
   * A press of the button on a stopped project's page. Any website can send requests here, and
   * so can every program and user of this Mac. So it only counts when the browser says that it
   * comes from a page at this very address, with a token that is only on our own page, and over
   * a connection of the user whose projects these are. Never passed on to a project.
   */
  async #handleStart(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    name: string,
    port: number,
  ): Promise<void> {
    const origin = namedOrigin(name, port);
    if (req.method !== "POST") return redirect(res, `${origin}/`, 303);
    await this.#projects.refresh();
    const project = this.#projects.get(name);
    if (!project) return sendPage(res, unknownPage(name, this.#projects.running()));
    if (!project.ports.has(port)) return sendPage(res, noSuchPortPage(project, port));
    if (!isFromPageAt(origin, req) || !isShortForm(req)) {
      return sendPage(res, refusedPage(project, port));
    }
    const body = await readForm(req);
    if (res.destroyed) return;
    const form = new URLSearchParams(body.complete ? body.start.toString("utf8") : "");
    const asked: Asked = { project, origin, path: pathIn(form) };
    if (project.running || this.#starts.isUnderWay(project.checkout)) {
      return sendPage(res, runningPage(asked));
    }
    if (!(await this.#tools.isOwnUser(req.socket))) {
      return sendPage(res, refusedPage(project, port, true));
    }
    const plan = await this.#tools.plan(project.checkout, this.#projects.checkouts());
    if (plan.kind !== "ready") return sendPage(res, cantStartPage(project, plan));
    // The token is for the command that the page showed, too.
    if (!this.#tokens.use(form.get("token") ?? "", aboutPress(project, port, plan))) {
      return sendPage(res, this.#withButton(asked, port, plan, true));
    }
    this.#log(`${name} is being started from its page`);
    this.#starts.begin(project.checkout, plan.start);
    redirect(res, origin + asked.path, 303);
  }

  #withButton(
    asked: Asked,
    port: number,
    plan: Extract<Plan, { kind: "ready" }>,
    isStale = false,
  ): Page {
    const { project } = asked;
    const token = this.#tokens.make(aboutPress(project, port, plan));
    const attempt = this.#attempt(project.checkout);
    return stoppedPage(asked, plan, token, { attempt, isStale });
  }

  /** The last start from its page, or a restart that came to nothing. */
  #attempt(checkout: Checkout): Attempt | null {
    return this.#starts.of(checkout) ?? failedAttempt(checkout);
  }

  /** What there is at the address of a project that doesn't run. Changes nothing. */
  async #stopped(
    req: http.IncomingMessage,
    project: Project,
    port: number,
    path: string,
  ): Promise<Page> {
    const { checkout } = project;
    const isGet = req.method === "GET";
    // A form that the project's own page sent can't be sent again, so that opens the start.
    const asked = { project, origin: namedOrigin(project.name, port), path: isGet ? path : "/" };
    const attempt = this.#starts.of(checkout);
    if (attempt?.failure === null) {
      const start = await this.#forOwnUser(req, attempt.start);
      return startingPage(asked, attempt.at, start, isGet);
    }
    if (!isForPerson(req)) return notRunningPage(project, port);
    if (!(await this.#tools.isOwnUser(req.socket))) return notRunningPage(project, port, true);
    const plan = await this.#tools.plan(checkout, this.#projects.checkouts());
    if (plan.kind !== "ready") return cantStartPage(project, plan);
    return this.#withButton(asked, port, plan);
  }

  /** Commands and folders are for the user whose projects these are, as in the registry. */
  async #forOwnUser<T>({ socket }: http.IncomingMessage, value: T): Promise<T | undefined> {
    return (await this.#tools.isOwnUser(socket)) ? value : undefined;
  }

  /** Its server refuses connections, although it runs. */
  async #silent(
    req: http.IncomingMessage,
    project: Project,
    port: number,
    origin: string,
    path: string,
  ): Promise<Page> {
    const { run, lastRun } = project.checkout;
    const canRetry = req.method === "GET";
    const attempt = this.#starts.of(project.checkout);
    if (run?.install && isInstalling(project.checkout)) {
      const install = await this.#forOwnUser(req, run.install);
      return installingPage({ project, origin, path }, run.install.startedAt, install, canRetry);
    }
    const since = run?.install?.endedAt ?? attempt?.at ?? run?.startedAt ?? 0;
    if (Date.now() - since > STARTING_MS) return notAnsweringPage(project, port, canRetry);
    const start = await this.#forOwnUser(req, run?.start ?? attempt?.start ?? lastRun);
    return startingPage({ project, origin, path }, since, start, canRetry);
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
    if (target.kind === "named" && isStartPath(path)) {
      return sendText(res, 400, "Portmates only takes the button of its own page here.");
    }
    let route: Route | Page;
    if (target.kind === "named") route = await this.#namedRoute(req, target.name, port, path);
    else {
      await this.#projects.refresh();
      const project = target.kind === "plain" ? this.#projects.defaultFor(port) : undefined;
      route = project ? plainRoute(project, port) : await this.#list(404);
    }
    if (socket.destroyed) return;
    if ("status" in route) return sendPage(res, route);
    if (!(await this.#restarts.isUp(route.project, port))) {
      return sayRestarting(req, res, route.project.name);
    }
    if (!socket.destroyed)
      forwardUpgrade(req, res, socket, head, route, path, this.#events(req, res, route, path));
  }

  async #namedRoute(
    req: http.IncomingMessage,
    name: string,
    port: number,
    path: string,
  ): Promise<Route | Page> {
    let project = this.#projects.get(name);
    if (!project?.running || !project.ports.has(port)) {
      // It may have started a moment ago.
      await this.#projects.refresh();
      project = this.#projects.get(name);
    }
    if (!project) return unknownPage(name, this.#projects.running());
    const privatePort = project.ports.get(port);
    if (privatePort === undefined) return noSuchPortPage(project, port);
    if (!project.running) return this.#stopped(req, project, port, path);
    return { project, publicPort: port, privatePort, named: true };
  }

  #forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Route,
    path: string,
    body: ReadBody | null = null,
  ): void {
    const { project, publicPort } = route;
    const go = (to: Route): void => {
      forward(req, res, to, path, this.#events(req, res, to, path, body), body);
    };
    if (!this.#restarts.concerns(project, publicPort)) {
      go(route);
      return;
    }
    const page = async (since: number): Promise<Page> => {
      const now = this.#projects.get(project.name) ?? project;
      const origin = `http://${req.headers.host}`;
      if (isInstalling(now.checkout)) return this.#silent(req, now, publicPort, origin, path);
      const start = await this.#forOwnUser(req, now.checkout.restart?.start);
      return restartingPage({ project: now, origin, path }, since, start);
    };
    this.#restarts.pass(req, res, project, publicPort, page).then(
      (now) => {
        const privatePort = now?.ports.get(publicPort);
        if (now && privatePort !== undefined) go({ ...route, project: now, privatePort });
      },
      (error) => this.#failed(res, error),
    );
  }

  #events(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Route,
    path: string,
    body: ReadBody | null = null,
  ): ForwardEvents {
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
        const answer = async (): Promise<Page | null> => {
          await this.#projects.refresh();
          const current = this.#projects.get(project.name) ?? project;
          // It was stopped to start again a moment before that was seen here.
          if (this.#restarts.concerns(current, publicPort)) {
            const isLost = isWebSocket(req) || (hasBody(req) && !body?.complete);
            if (isLost) sayRestarting(req, res, current.name);
            else this.#forward(req, res, { ...route, project: current }, path, body);
            return null;
          }
          const { host = "" } = req.headers;
          if (current.running)
            return this.#silent(req, current, publicPort, `http://${host}`, path);
          // The button works only at the project's own address.
          if (!named) return notRunningPage(current, publicPort);
          return this.#stopped(req, current, publicPort, path);
        };
        answer().then(
          (page) => page && sendPage(res, page),
          (error) => this.#failed(res, error),
        );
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

const isStartPath = (path: string): boolean => path.split("?", 1)[0] === START_PATH;

/** What a token is for: this project at this address, and what would start. */
const aboutPress = (
  { name, dir }: Project,
  port: number,
  { start: { command, cwd, extras = [] }, install = [] }: Extract<Plan, { kind: "ready" }>,
): string => JSON.stringify([name, dir, port, command, cwd, extras, install]);

/**
 * Whether the browser says that a form was sent from a page at this address, and no other
 * project's or website's. The Fetch Metadata headers can be missing, but not say anything else.
 */
function isFromPageAt(origin: string, { headers }: http.IncomingMessage): boolean {
  const { "sec-fetch-site": site = "same-origin", "sec-fetch-mode": mode = "navigate" } = headers;
  return headers.origin === origin && site === "same-origin" && mode === "navigate";
}

/** Whether a person would see the reply, as opposed to an image or a script that asks. */
const isForPerson = ({ method, headers }: http.IncomingMessage): boolean =>
  (method === "GET" || method === "POST") &&
  headers.upgrade === undefined &&
  (headers["sec-fetch-dest"] ?? "document") === "document";

/** Where to go once the project answers. It goes after the project's own address, always. */
function pathIn(form: URLSearchParams): string {
  const path = form.get("path") ?? "";
  return /^\/[\x21-\x7e]*$/.test(path) && !isStartPath(path) ? path : "/";
}

/** 307 keeps the method, so a browser sends a form again as it was. 303 makes it a GET. */
function redirect(res: http.ServerResponse, location: string, status: 303 | 307 = 307): void {
  res.writeHead(status, {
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
