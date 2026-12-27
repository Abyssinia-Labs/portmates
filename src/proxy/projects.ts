import { exists } from "../config.ts";
import { isBetween } from "../restart.ts";
import { lastUsed } from "../status.ts";
import type { Checkout, Registry } from "../types.ts";
import { isProjectName } from "./hosts.ts";

/** What the proxy needs to know about a checkout. */
export interface Project {
  name: string;
  /** Tells apart two checkouts that had the same name one after the other. */
  dir: string;
  /** Also while it restarts, although nothing runs then for a moment. */
  running: boolean;
  /** Public port to private port. */
  ports: ReadonlyMap<number, number>;
  /** All that the registry says about it. */
  checkout: Checkout;
}

/** The registry as last read. Requests to a named project use this without waiting. */
export class Projects {
  #byName: ReadonlyMap<string, Project> = new Map();
  /** Public port to the name of the project that has plain localhost there. */
  #defaults: ReadonlyMap<number, string> = new Map();
  #releasedAt = 0;
  #reading: Promise<void> | null = null;
  #failing = false;
  /** The runs seen alive at the last read, as "pid startedAt". */
  #alive: ReadonlySet<string> = new Set();
  readonly #registry: Registry;
  readonly #isRunning: (checkout: Checkout) => boolean;
  readonly #log: (message: string) => void;

  constructor(
    registry: Registry,
    isRunning: (checkout: Checkout) => boolean,
    log: (message: string) => void,
  ) {
    this.#registry = registry;
    this.#isRunning = isRunning;
    this.#log = log;
  }

  /** Reads the registry again. Callers that arrive during a read share it. */
  refresh(): Promise<void> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  get(name: string): Project | undefined {
    return this.#byName.get(name);
  }

  running(): Project[] {
    return [...this.#byName.values()].filter((project) => project.running);
  }

  /** The last one used first. */
  stopped(): Project[] {
    return [...this.#byName.values()]
      .filter((project) => !project.running)
      .toSorted((a, b) => lastUsed(b.checkout) - lastUsed(a.checkout));
  }

  /** Everything in the registry that can have an address. */
  checkouts(): Checkout[] {
    return [...this.#byName.values()].map(({ checkout }) => checkout);
  }

  /** The one that ended last, unless a person asked for the ports since. */
  lastEnded(): Project | undefined {
    const [last] = this.stopped();
    return last && lastUsed(last.checkout) > this.#releasedAt ? last : undefined;
  }

  /** The public ports of projects that don't run, and whose folder is there. */
  async stoppedPorts(): Promise<Set<number>> {
    const ports = new Set<number>();
    for (const project of this.stopped()) {
      const more = [...project.ports.keys()].filter((port) => !ports.has(port));
      // Most share a port, so only a few folders have to be looked at.
      if (more.length === 0 || !(await isThere(project))) continue;
      for (const port of more) ports.add(port);
    }
    return ports;
  }

  /** The project for plain localhost on this port, if it is set and running. */
  defaultFor(port: number): Project | undefined {
    const name = this.#defaults.get(port);
    const project = name === undefined ? undefined : this.#byName.get(name);
    return project?.running && project.ports.has(port) ? project : undefined;
  }

  async #read(): Promise<void> {
    try {
      const state = await this.#registry.read();
      const byName = new Map<string, Project>();
      const alive = new Set<string>();
      for (const checkout of state.checkouts) {
        // Names end up in redirects and links, so one that isn't a DNS label is no project.
        if (!isProjectName(checkout.name)) continue;
        const isAlive = this.#stillRuns(checkout);
        if (isAlive) alive.add(runKey(checkout));
        const running = isAlive || isBetween(checkout);
        byName.set(checkout.name, {
          name: checkout.name,
          dir: checkout.dir,
          running,
          ports: new Map(checkout.ports.map((port) => [port.publicPort, port.privatePort])),
          checkout,
        });
      }
      this.#byName = byName;
      this.#alive = alive;
      this.#defaults = new Map(state.plainLocalhost?.map(({ port, name }) => [port, name]));
      this.#releasedAt = state.portsReleasedAt ?? 0;
      this.#failing = false;
    } catch {
      // Keep what we knew: one unreadable moment shouldn't cut off every project.
      if (!this.#failing) this.#log("could not read the registry; using what was last read");
      this.#failing = true;
    }
  }

  /**
   * isRunning may have to ask `ps` whether a pid was given to another process
   * since, which holds everything up for some milliseconds. For a run we saw
   * alive a second ago, it is enough that the process still exists.
   */
  #stillRuns(checkout: Checkout): boolean {
    if (!checkout.run || !this.#alive.has(runKey(checkout))) return this.#isRunning(checkout);
    try {
      process.kill(checkout.run.pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
}

const runKey = ({ run }: Checkout): string => `${run?.pid} ${run?.startedAt}`;

/** A folder that can't be looked at, on a disk that is asleep for example, isn't gone. */
export const isThere = ({ dir }: Pick<Project, "dir">): Promise<boolean> =>
  exists(dir).catch(() => true);
