import { type IncomingHttpHeaders, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isPublicPort } from "./config.ts";
import { answersOn, listenersOf } from "./listeners.ts";
import type { ProcessInfo } from "./processes.ts";
import type { Checkout, Listener, PortMapping } from "./types.ts";

/**
 * Finds a project that listens on another port than Portmates expects. Many ports
 * of a dev server aren't its app, and a project can simply be slow. Calling a
 * project wrong that is fine is much worse than missing one, so this only speaks
 * up when all of this holds:
 *
 * - The port could be in a portmates.json. Helpers ask the system for any free
 *   port and get one from 49152 on.
 * - It shows a browser something: a page, a redirect or a login. Backends, APIs,
 *   WebSocket servers and inspectors answer "/" with a short text, JSON or an error.
 * - It is no backend known by name, nor anything that belongs to one.
 * - The project has settled: it uses hardly any CPU time any more.
 * - Nothing else can still become the app. That may be a program beside this
 *   server, or a script that started it and starts the app later. Those get much longer.
 *
 * When another of the project's ports does answer, only a server with a page counts.
 */

/**
 * Backends that run on the developer's machine, as ps names them: 16 characters.
 * `convex dev` starts this one, and serves a dashboard with pages itself.
 */
const BACKENDS = ["convex-local-bac"];

/** Programs that ask for port 0 get one from here on (sysctl net.inet.ip.portrange.first). */
const FIRST_RANDOM_PORT = 49_152;
/** The part of one core that a server which only waits stays below. */
const QUIET_LOAD = 0.05;
const PROBE_MS = 5_000;
/** Each question can start a build and is in the server's log, so not too many of them. */
const PROBES = 5;

const TIMING = {
  /** Between two looks, at first. */
  look: 2_000,
  /** Later, a project that is still not there gets looked at less and less often. */
  slowerAfter: 90_000,
  slowest: 60_000,
  /**
   * When something else may still become the app: how long since the start, and how
   * long quiet. Filling a local backend takes a minute, much of it spent waiting.
   */
  unsure: 90_000,
  unsureQuiet: 30_000,
};

export interface ElsewhereOptions {
  checkout: Checkout;
  /** The project's own processes, without its extras: those are known not to be the app. */
  processes(): Promise<ProcessInfo[]>;
  /** The command and arguments of each of these. They can hold secrets, so they go nowhere else. */
  commandLines(pids: number[]): Promise<Map<number, string>>;
  /** The CPU time each of these has used so far, in ms. */
  cpuTimes(pids: number[]): Promise<Map<number, number>>;
  /**
   * Called when the answer changes, with the most likely port first, and the
   * project's ports that don't answer. No ports: there is nothing to say any more.
   */
  onChange(ports: number[], silent: PortMapping[]): void;
  timing?: Partial<typeof TIMING>;
}

/** Looks until every port of the project answers, or `signal` ends it. */
export async function watchElsewhere(
  options: ElsewhereOptions,
  signal: AbortSignal,
): Promise<void> {
  const { checkout, processes, commandLines, cpuTimes, onChange } = options;
  const timing = { ...TIMING, ...options.timing };
  const taken = new Set(checkout.ports.flatMap((port) => [port.publicPort, port.privatePort]));
  const probes = new Map<string, number>();
  const began = performance.now();
  let known: number[] = [];
  let before: { at: number; key: string; cpu: Map<number, number> } | null = null;
  let quietSince: number | null = null;
  let nextLook = 0;
  let pause = timing.look;

  const change = (ports: number[], silent: PortMapping[] = []) => {
    if (signal.aborted || ports.join() === known.join()) return;
    known = ports;
    onChange(ports, silent);
  };

  while (true) {
    await delay(timing.look, undefined, { signal });
    const silent = await unanswered(checkout);
    if (silent.length === 0) return change([]);
    if (performance.now() < nextLook) continue;
    if (performance.now() - began > timing.slowerAfter) {
      pause = Math.min(pause * 1.5, timing.slowest);
    }
    nextLook = performance.now() + pause;

    const own = await processes();
    const pids = own.map(({ pid }) => pid);
    const listeners = await listenersOf(pids);
    // A server on the public port itself is explained in another way.
    const escaped = new Set(listeners.map(({ port }) => port));
    if (silent.every(({ publicPort }) => escaped.has(publicPort))) return change([]);
    const backends = own.filter(isBackend);
    const candidates = distinct(
      listeners.filter(
        ({ pid, port }) =>
          couldBeConfigured(port) &&
          !taken.has(port) &&
          !backends.some((backend) => areRelated(own, pid, backend.pid)),
      ),
    );
    if (candidates.length === 0) {
      before = quietSince = null;
      change([]);
      continue;
    }

    const at = performance.now();
    const cpu = await cpuTimes(pids);
    const key = candidates.map(({ pid, port }) => `${pid}:${port}`).join();
    const isQuiet =
      before !== null && before.key === key && usedSince(before.cpu, cpu) < load(at - before.at);
    quietSince = isQuiet ? (quietSince ?? (before?.at as number)) : null;
    before = { at, key, cpu };
    if (quietSince === null) continue;

    const answers = await askAll(candidates, probes);
    // Where one app is in its place, another program is more likely an API or a tool.
    const isPartly = silent.length < checkout.ports.length;
    const apps = isPartly ? answers.filter(({ hasPage }) => hasPage) : answers;
    if (apps.length === 0) {
      change([]);
      continue;
    }
    // Dev servers start helpers and listen themselves. What only starts commands doesn't.
    const serving = new Set(listeners.map(({ pid }) => pid));
    const servers = apps.map(
      ({ pid }) => aboveOf(own, pid).findLast((one) => serving.has(one)) ?? pid,
    );
    const isUnsure =
      own.some(({ pid }) => !servers.some((server) => areRelated(own, pid, server))) ||
      (await isStartedByScript(own, servers, commandLines));
    const now = performance.now();
    if (isUnsure && (now - began < timing.unsure || now - quietSince < timing.unsureQuiet)) {
      continue;
    }
    change([...new Set(apps.map(({ port }) => port))], silent);
  }
}

const load = (elapsed: number): number => elapsed * QUIET_LOAD;

export const isBackend = ({ command }: { command: string }): boolean =>
  BACKENDS.includes(command.slice(0, 16));

/** Whether this can be an app's usual port, rather than one that a helper was given. */
export const couldBeConfigured = (port: number): boolean =>
  isPublicPort(port) && port < FIRST_RANDOM_PORT;

/** The project's ports where nothing listens. */
async function unanswered({ ports }: Checkout): Promise<PortMapping[]> {
  const answers = await Promise.all(ports.map(({ privatePort }) => answersOn(privatePort)));
  return ports.filter((_, index) => !answers[index]);
}

/** In ms. Another process than before, or none at all, means that nobody can tell. */
function usedSince(before: Map<number, number>, now: Map<number, number>): number {
  let used = 0;
  for (const [pid, time] of now) used += time - (before.get(pid) ?? Number.NEGATIVE_INFINITY);
  return now.size > 0 && before.size === now.size ? used : Number.POSITIVE_INFINITY;
}

/** This process, the one that started it, and so on. */
function aboveOf(all: ProcessInfo[], pid: number): number[] {
  const above: number[] = [];
  for (let at = all.find((one) => one.pid === pid); at; ) {
    const { pid: current, parent } = at;
    above.push(current);
    at = all.find((one) => one.pid === parent);
  }
  return above;
}

/** Whether one of them started the other, directly or not. */
const areRelated = (all: ProcessInfo[], one: number, other: number): boolean =>
  aboveOf(all, one).includes(other) || aboveOf(all, other).includes(one);

/**
 * Whether one of these servers was started by a script of the project's own, such as
 * `bun run scripts/dev-local.ts`. Such a script can go on to start the app. What only
 * passes a command on can't: `bun run dev`, `sh -c vite`, or a watcher that restarts
 * the script which is the server itself.
 */
async function isStartedByScript(
  all: ProcessInfo[],
  servers: number[],
  commandLines: ElsewhereOptions["commandLines"],
): Promise<boolean> {
  const lines = await commandLines(all.map(({ pid }) => pid));
  return servers.some((server) => {
    const own = scriptsIn(lines.get(server) ?? "");
    const above = aboveOf(all, server).slice(1);
    return above.some((pid) => scriptsIn(lines.get(pid) ?? "").some((one) => !own.includes(one)));
  });
}

/** The words of a command that name a script, other than those of installed packages. */
export function scriptsIn(line: string): string[] {
  const [program = "", ...words] = line.trim().split(/\s+/);
  // What follows -c isn't a file, but a command, which has its own process.
  const isShell = /^-?(?:.*\/)?(?:ba|z|da|k)?sh$/.test(program);
  if (isShell && words.some((word) => /^-[a-z]*c$/.test(word))) return [];
  const scripts = isShell ? words.filter((word) => !word.startsWith("-")).slice(0, 1) : [];
  for (const word of [program, ...words]) {
    if (/\.(?:[cm]?[jt]sx?|sh|py|rb)$/i.test(word)) scripts.push(word);
  }
  return scripts.filter((word) => !/(?:^|\/)(?:node_modules|\.yarn|corepack)\//.test(word));
}

/** One for each port of a process: a server can have an IPv4 and an IPv6 socket there. */
const distinct = (listeners: Listener[]): Listener[] => [
  ...new Map(listeners.map((one) => [`${one.pid}:${one.port}`, one])).values(),
];

/** The ones that answer like an app: first those with a page, then by number. */
async function askAll(candidates: Listener[], probes: Map<string, number>) {
  const answers = await Promise.all(
    candidates.map(async (listener) => {
      const key = `${listener.pid}:${listener.port}`;
      const count = probes.get(key) ?? 0;
      // Below zero: what it said when it counted as an app.
      if (count < 0) return { ...listener, hasPage: count === -1 };
      if (count >= PROBES) return null;
      probes.set(key, count + 1);
      const answer = await askForPage(listener);
      if (answer) probes.set(key, answer.hasPage ? -1 : -2);
      return answer && { ...listener, ...answer };
    }),
  );
  return answers
    .flatMap((answer) => (answer ? [answer] : []))
    .sort((a, b) => Number(b.hasPage) - Number(a.hasPage) || a.port - b.port);
}

/** Null when it isn't an app, as far as its answer tells. */
async function askForPage({ address, port }: Listener): Promise<{ hasPage: boolean } | null> {
  const host = address === "*" ? "127.0.0.1" : address;
  const answer = await ask(host, port, "/");
  if (!answer) return null;
  const { status, headers } = answer;
  const hasPage = status < 300 && /\bhtml\b/i.test(headers["content-type"] ?? "");
  const isRedirect = status >= 300 && status < 400 && headers.location !== undefined;
  const isLogin = status === 401 && headers["www-authenticate"] !== undefined;
  if (!hasPage && !isRedirect && !isLogin) return null;
  // Browsers that tests start can be inspected too, and those do have a page there.
  const inspector = await ask(host, port, "/json/version");
  if (inspector?.body.includes('"webSocketDebuggerUrl"')) return null;
  return { hasPage };
}

function ask(
  host: string,
  port: number,
  path: string,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string } | null> {
  return new Promise((resolve) => {
    const headers = { Host: `localhost:${port}`, Accept: "text/html,*/*" };
    const signal = AbortSignal.timeout(PROBE_MS);
    const question = request({ host, port, path, headers, signal, agent: false });
    question.on("error", () => resolve(null));
    question.on("response", (response) => {
      const { statusCode: status = 0, headers } = response;
      let body = "";
      const finish = () => {
        response.destroy();
        resolve({ status, headers, body });
      };
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 4096) finish();
      });
      response.on("end", finish);
      response.on("error", finish);
    });
    question.end();
  });
}
