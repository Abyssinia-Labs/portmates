import { ESTABLISHED, LISTEN, type Look, readSockets, type Socket } from "./idle/connections.ts";
import { isInstalling } from "./registry.ts";
import { type Checkout, IDLE_HOURS, type Registry, staysOn } from "./types.ts";

export interface IdleOptions {
  registry: Pick<Registry, "read" | "noteRun">;
  /**
   * The processes that belong to each of these running projects, by project name.
   * What they do doesn't count as use. Asked only when a connection makes it necessary.
   */
  ownPids(checkouts: Checkout[]): Promise<Map<string, Set<number>>>;
  /** Stops a project that nobody used for as long as is allowed. */
  stop(checkout: Checkout): Promise<void>;
  /** Called after each look with the projects that nobody has used for a while, and since when. */
  tell?(unused: Record<string, number>): void;
  log(message: string): void;
}

/** What the watch needs from the machine it runs on. */
export interface Machine {
  look(ports: ReadonlySet<number>): Promise<Look | null>;
  /** In ms, never set back. Whether it goes on while the Mac sleeps doesn't matter. */
  now(): number;
  /** As Date.now(). Only written down, never used to measure. */
  date(): number;
  /** How long to wait for an answer about connections or processes. */
  patienceMs: number;
}

/**
 * How often to look. The kernel lists a connection for 30 seconds after it was
 * closed, so even one short request is seen, with 10 seconds to spare for a busy Mac.
 */
export const LOOK_MS = 20_000;
/** At most this often is `usedAt` written for each project. */
const NOTE_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
/** From when on others are told that nobody uses a project, unless it is stopped too soon after. */
const TELL_MS = HOUR_MS;

const thisMac: Machine = {
  look: readSockets,
  now: () => performance.now(),
  date: () => Date.now(),
  patienceMs: 10_000,
};

/**
 * Watches whether the projects that run in the background are used, and stops the
 * ones that aren't. The background proxy does this for all of them, because one
 * look at the kernel's list of connections costs the same for one project as for
 * thirty. Never throws.
 */
export function watchIdle(options: IdleOptions): { close(): void } {
  const watch = new IdleWatch(options);
  let closed = false;
  let timer: NodeJS.Timeout;
  const look = async (): Promise<void> => {
    const startedAt = performance.now();
    await watch.look();
    if (!closed) options.tell?.(watch.unused);
    // From start to start, however long the look itself took.
    const left = LOOK_MS - (performance.now() - startedAt);
    if (!closed) timer = setTimeout(look, Math.max(0, left));
  };
  timer = setTimeout(look, 0);
  return {
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}

/** What is known about one run. All of it is lost with the proxy, and then it counts as used. */
interface Watched {
  name: string;
  /** For how long nobody used it, without a gap in which that couldn't be seen. */
  unusedMs: number;
  /** The time at which that began, once it is worth telling. */
  since: number | null;
  /** When it was last seen used, if that isn't in the registry yet. */
  unnoted: number | null;
  notedAt: number;
  /** `usedAt` as last read or written here. Another value is somebody else's, who saw it used. */
  known: number | undefined;
  /** The connections of the look before, and whether each was only a check or the project's own. */
  before: ReadonlyMap<string, Verdict>;
  /** Clients in the look before, and whether they belong to the project. */
  clients: ReadonlyMap<number, boolean>;
  stopping: boolean;
}

/** silent: nothing was sent, as when Portmates checks whether a port answers. */
type Verdict = "silent" | "own" | "used";

/** A connection as this look shows it. Often only one of its two ends is left. */
interface Connection {
  key: string;
  client?: Socket;
  server?: Socket;
}

export class IdleWatch {
  #runs = new Map<string, Watched>();
  #last: { startedAt: number; wake: string } | null = null;
  readonly #options: IdleOptions;
  readonly #machine: Machine;

  constructor(options: IdleOptions, machine: Machine = thisMac) {
    this.#options = options;
    this.#machine = machine;
  }

  /** The projects that nobody has used for a while, by name, and since when. */
  get unused(): Record<string, number> {
    return Object.fromEntries(
      [...this.#runs.values()].flatMap(({ name, since }) =>
        since === null ? [] : [[name, since]],
      ),
    );
  }

  /**
   * One look at all projects. Before one is stopped, everything is read and looked at
   * once more. Never throws: after a failure, the next look finds that time is missing.
   */
  async look(): Promise<void> {
    try {
      const first = await this.#pass();
      if (first.size === 0) return;
      const second = await this.#pass();
      for (const [run, stop] of second) if (first.has(run)) stop();
    } catch {
      this.#last = null;
    }
  }

  /** The runs that nobody used for long enough, each with what stops it. */
  async #pass(): Promise<Map<Watched, () => void>> {
    const { registry } = this.#options;
    const due = new Map<Watched, () => void>();
    const { checkouts, idleHours = IDLE_HOURS } = await registry.read();
    const watched = checkouts.filter(
      (checkout) =>
        idleHours > 0 &&
        checkout.run?.background &&
        !checkout.run.stop &&
        !staysOn(checkout) &&
        // Nobody can use it yet.
        !isInstalling(checkout),
    );
    const entries = watched.map((checkout) => {
      const key = `${checkout.name} ${checkout.run?.pid} ${checkout.run?.startedAt}`;
      return { key, checkout, run: this.#runs.get(key) ?? newRun(checkout) };
    });
    this.#runs = new Map(entries.map(({ key, run }) => [key, run]));
    if (entries.length === 0) {
      this.#last = null;
      return due;
    }

    const startedAt = this.#machine.now();
    const ports = new Set(watched.flatMap(portsOf));
    const look = await this.#inTime(this.#machine.look(ports)).catch(() => null);
    const last = this.#last;
    this.#last = look && { startedAt, wake: look.wake };
    // Without an unbroken view, somebody may have come and gone unseen. After the Mac
    // slept that isn't likely, but whoever wakes it should find everything still there.
    const seenSince =
      last && last.wake === look?.wake && this.#machine.now() - last.startedAt <= look.lingerMs
        ? last.startedAt
        : null;

    const used = await this.#findUsed(entries, look?.sockets ?? []);
    const now = this.#machine.now();
    for (const { run, checkout } of entries) {
      const usedAt = checkout.run?.usedAt;
      const notedByOthers = usedAt !== run.known;
      run.known = usedAt;
      if (used.has(run)) run.unnoted = this.#machine.date();
      const unused = !used.has(run) && !notedByOthers && canTell(checkout, look);
      run.unusedMs = unused && seenSince !== null ? run.unusedMs + startedAt - seenSince : 0;
      const isLong = run.unusedMs >= Math.min(TELL_MS, (idleHours * HOUR_MS) / 2);
      run.since = isLong ? (run.since ?? this.#machine.date() - run.unusedMs) : null;

      if (run.unusedMs >= idleHours * HOUR_MS && !run.stopping) {
        due.set(run, () => this.#stop(run, checkout, idleHours));
      } else if (run.unnoted !== null && now - run.notedAt >= NOTE_MS) {
        await this.#note(run, checkout, now);
      }
    }
    return due;
  }

  async #inTime<T>(answer: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), this.#machine.patienceMs);
    });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Not awaited: stopping can take longer than a connection stays in the list. */
  #stop(run: Watched, checkout: Checkout, hours: number): void {
    const { log, stop } = this.#options;
    run.stopping = true;
    log(`stopping ${checkout.name}: nobody used it for ${hours} hours`);
    stop(checkout)
      .catch((error: unknown) => {
        log(`${checkout.name} didn't stop: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        run.stopping = false;
        run.unusedMs = 0;
        run.since = null;
      });
  }

  async #note(run: Watched, checkout: Checkout, now: number): Promise<void> {
    const usedAt = run.unnoted as number;
    run.unnoted = null;
    run.notedAt = now;
    if (usedAt <= (run.known ?? 0)) return;
    try {
      await this.#options.registry.noteRun(checkout.name, checkout.run?.pid as number, { usedAt });
      run.known = usedAt;
    } catch {
      // Only for people to read. The time that counts is kept here.
    }
  }

  async #findUsed(
    entries: { run: Watched; checkout: Checkout }[],
    sockets: Socket[],
  ): Promise<Set<Watched>> {
    const byPort = connectionsByPort(sockets);
    const open = entries.map((entry) => {
      const connections = portsOf(entry.checkout).flatMap((port) => byPort.get(port) ?? []);
      const isUnknown = ({ client }: Connection) =>
        client !== undefined &&
        !isSilent(client) &&
        client.pid !== process.pid &&
        !entry.run.clients.has(client.pid);
      return { ...entry, connections, asks: connections.some(isUnknown) };
    });
    const asking = open.filter(({ asks }) => asks).map(({ checkout }) => checkout);
    // Without an answer every client counts as somebody from outside.
    const own =
      asking.length > 0
        ? await this.#inTime(this.#options.ownPids(asking)).catch(
            () => new Map<string, Set<number>>(),
          )
        : new Map<string, Set<number>>();

    const used = new Set<Watched>();
    for (const { run, checkout, connections } of open) {
      const clients = new Map<number, boolean>();
      const verdicts = new Map<string, Verdict>();
      for (const { key, client, server } of connections) {
        const end = (client ?? server) as Socket;
        const before = run.before.get(key);
        let isOwn = before === "own";
        if (client && !isSilent(client)) {
          isOwn = run.clients.get(client.pid) ?? own.get(checkout.name)?.has(client.pid) ?? false;
          clients.set(client.pid, isOwn);
        }
        const verdict = isOwn ? "own" : isSilent(end) ? "silent" : "used";
        verdicts.set(key, verdict);
        if (verdict === "own") continue;
        // A check is over at once. What stays open without a word is a browser's, perhaps.
        const counts =
          end.state === ESTABLISHED
            ? verdict === "used" || before !== undefined
            : verdict === "used" && before !== "used";
        if (counts) used.add(run);
      }
      run.before = verdicts;
      // Only those seen just now, because pids are given out again.
      run.clients = clients;
    }
    return used;
  }
}

const newRun = ({ name, run }: Checkout): Watched => ({
  name,
  unusedMs: 0,
  since: null,
  unnoted: null,
  notedAt: Number.NEGATIVE_INFINITY,
  known: run?.usedAt,
  before: new Map(),
  clients: new Map(),
  stopping: false,
});

const portsOf = ({ ports }: Checkout): number[] => ports.map(({ privatePort }) => privatePort);

/**
 * Where nothing listens there is nothing to use, so then people may well use it on
 * a port that Portmates doesn't know. It also shows that the list was read right.
 */
function canTell(checkout: Checkout, look: Look | null): boolean {
  if (checkout.run?.elsewhere?.length) return false;
  const ports = portsOf(checkout);
  return (look?.sockets ?? []).some(
    ({ state, localPort }) => state === LISTEN && ports.includes(localPort),
  );
}

/** The headers of the one packet that closes a connection, over IPv6. */
const CLOSING_BYTES = 72;
const isSilent = ({ sent, received }: Socket): boolean => sent === 0 && received <= CLOSING_BYTES;

/** Both ends of a connection within this Mac are in the list, so they are put together. */
function connectionsByPort(sockets: Socket[]): Map<number, Connection[]> {
  const byPort = new Map<number, Map<number, Connection>>();
  const add = (server: number, client: number, end: Partial<Connection>): void => {
    const connections = byPort.get(server) ?? new Map<number, Connection>();
    byPort.set(server, connections);
    const known = connections.get(client) ?? { key: `${client}>${server}` };
    connections.set(client, { ...known, ...end });
  };
  for (const socket of sockets) {
    const { localPort, remotePort } = socket;
    if (remotePort === 0) continue;
    add(remotePort, localPort, { client: socket });
    add(localPort, remotePort, { server: socket });
  }
  return new Map([...byPort].map(([port, connections]) => [port, [...connections.values()]]));
}
