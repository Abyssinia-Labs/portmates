import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { canConnect } from "../listeners.ts";
import { failedRestart, isBack, restartingSince } from "../restart.ts";
import type { Checkout } from "../types.ts";
import { type Page, sendPage, sendText } from "./pages.ts";
import type { Project, Projects } from "./projects.ts";
import { notRunningPage } from "./start-pages.ts";
import type { Attempt, Failure } from "./starts.ts";

/** How long a request that nobody sees a page for waits until the project is back. */
const WAIT_MS = 10_000;
/** How many may wait at a time, for all projects together. */
const MAX_WAITING = 100;
const LOOK_EVERY_MS = 100;

export interface Limits {
  waitMs?: number;
  maxWaiting?: number;
}

/**
 * What happens to requests while a project restarts. It only looks at what the registry and the
 * project's port say, so no request can start, prolong or end a restart. Of a request that
 * waits, its body isn't read, and nothing is kept.
 */
export class Restarts {
  readonly #projects: Projects;
  readonly #waitMs: number;
  readonly #maxWaiting: number;
  /** The last restart after which each project and port answered. */
  readonly #answered = new Map<string, string>();
  /** One look for all that wait for the same port. */
  readonly #looks = new Map<string, Promise<void>>();
  /** A request that comes here twice still waits only once. */
  readonly #deadlines = new WeakMap<IncomingMessage, number>();
  readonly #closed = new AbortController();
  #waiting = 0;

  constructor(projects: Projects, { waitMs = WAIT_MS, maxWaiting = MAX_WAITING }: Limits = {}) {
    this.#projects = projects;
    this.#waitMs = waitMs;
    this.#maxWaiting = maxWaiting;
  }

  /** How many requests wait now. */
  get waiting(): number {
    return this.#waiting;
  }

  close(): void {
    this.#closed.abort();
  }

  /** Whether it restarts, and wasn't seen to answer on this port since. */
  concerns({ name, checkout }: Project, port: number): boolean {
    if (restartingSince(checkout) === null) return false;
    return !isBack(checkout) || this.#answered.get(`${name} ${port}`) !== checkout.restart?.id;
  }

  /** Whether requests can go to it again. Until the new run is there, the old one may answer. */
  async isUp(project: Project, port: number): Promise<boolean> {
    if (!this.concerns(project, port)) return true;
    const { name, checkout, ports } = project;
    const privatePort = ports.get(port);
    if (!isBack(checkout) || privatePort === undefined) return false;
    if (!(await canConnect(privatePort, "127.0.0.1"))) return false;
    this.#answered.set(`${name} ${port}`, checkout.restart?.id ?? "");
    return true;
  }

  /**
   * Gives the project once a request can go to it. Null when that was answered here, or when
   * the client is gone: a page that is opened gets `page`, and everything else waits.
   */
  async pass(
    req: IncomingMessage,
    res: ServerResponse,
    project: Project,
    port: number,
    page: (since: number) => Promise<Page>,
  ): Promise<Project | null> {
    // What was read before may be a moment old, and it can have come back or be stopped by now.
    await this.#projects.refresh();
    const latest = this.#projects.get(project.name) ?? project;
    if (latest.ports.has(port) && (await this.isUp(latest, port))) return latest;
    if (opensPage(req)) {
      sendPage(res, await page(restartingSince(latest.checkout) ?? Date.now()));
      return null;
    }
    const { name } = project;
    if (!(await this.#wait(req, res, name, port))) {
      sayRestarting(req, res, name);
      return null;
    }
    if (res.destroyed) return null;
    const now = this.#projects.get(name);
    if (now?.running && now.ports.has(port)) return now;
    if (hasBody(req)) res.setHeader("Connection", "close");
    sendPage(res, notRunningPage(now ?? project, port));
    return null;
  }

  /** False when it took too long, too many wait already, or the client is gone. */
  async #wait(
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    port: number,
  ): Promise<boolean> {
    const deadline = this.#deadlines.get(req) ?? performance.now() + this.#waitMs;
    this.#deadlines.set(req, deadline);
    const left = deadline - performance.now();
    if (res.destroyed || left <= 0 || this.#waiting >= this.#maxWaiting) return false;
    this.#waiting += 1;
    let giveUp = () => {};
    const enough = new Promise<false>((resolve) => {
      giveUp = () => resolve(false);
    });
    const timer = setTimeout(giveUp, left);
    res.once("close", giveUp);
    try {
      return await Promise.race([this.#look(name, port).then(() => true), enough]);
    } finally {
      this.#waiting -= 1;
      clearTimeout(timer);
      res.off("close", giveUp);
    }
  }

  /** Resolves once the project answers there, or once it no longer restarts. */
  #look(name: string, port: number): Promise<void> {
    const key = `${name} ${port}`;
    const look = async () => {
      for (;;) {
        await this.#projects.refresh();
        const project = this.#projects.get(name);
        if (!project || (await this.isUp(project, port))) return;
        const { signal } = this.#closed;
        await delay(LOOK_EVERY_MS, undefined, { signal }).catch(() => {});
        if (signal.aborted) return;
      }
    };
    let looking = this.#looks.get(key);
    if (!looking) {
      looking = look().finally(() => this.#looks.delete(key));
      this.#looks.set(key, looking);
    }
    return looking;
  }
}

/** For what can't wait, or did for too long. */
export function sayRestarting(req: IncomingMessage, res: ServerResponse, name: string): void {
  if (res.destroyed) return;
  res.setHeader("Retry-After", "2");
  // Its body is still on the way, and nobody will read it.
  if (hasBody(req)) res.setHeader("Connection", "close");
  sendText(res, 503, `${name} is restarting. Try again in a moment.`);
}

export const hasBody = ({ headers }: IncomingMessage): boolean =>
  (headers["content-length"] ?? "0") !== "0" || headers["transfer-encoding"] !== undefined;

/**
 * Whether the reply becomes a page in a browser's window. An open page's own requests, images,
 * curl and forms that are sent wait instead: they would fail, or be lost.
 */
function opensPage({ method, headers }: IncomingMessage): boolean {
  if (method !== "GET") return false;
  const { "sec-fetch-mode": mode, "sec-fetch-dest": dest, accept = "" } = headers;
  // Browsers from before 2023 may say neither.
  if (mode === undefined && dest === undefined) return /\btext\/html\b/i.test(accept);
  return (mode ?? "navigate") === "navigate" && (dest ?? "document") === "document";
}

/** A restart that came to nothing, as a start from the project's page that failed. */
export function failedAttempt(checkout: Checkout): Attempt | null {
  const restart = failedRestart(checkout);
  if (!restart) return null;
  const { dir, lastRun } = checkout;
  const { startedAt = restart.at, endedAt, failed = false } = lastRun ?? {};
  const afterMs = endedAt === undefined ? null : endedAt - startedAt;
  const { installed } = checkout;
  const isAboutPackages =
    failed && installed !== undefined && !installed.lockfile && installed.at >= restart.at;
  let failure: Failure = { kind: "ended", withError: failed, afterMs };
  if (restart.refused) failure = { kind: "refused" };
  else if (isAboutPackages) failure = { kind: "packages" };
  return {
    dir,
    start: restart.start,
    at: restart.at,
    run: startedAt,
    failure,
  };
}
