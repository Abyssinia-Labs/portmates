import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { replaceOutput, startInBackground } from "../background.ts";
import { noteFailure } from "../commands/autostart.ts";
import { errorText } from "../commands/context.ts";
import { type Obstacle, planStart } from "../commands/start.ts";
import { type MissingDependencies, missingDependencies } from "../dependencies.ts";
import { readSockets } from "../idle/connections.ts";
import { findInstall, InstallFailed, type NeededInstall } from "../install.ts";
import { isRunning } from "../registry.ts";
import { findMain, silentApps } from "../status.ts";
import {
  type Checkout,
  PortmatesError,
  type ProjectStatus,
  type Registry,
  type StartCommand,
} from "../types.ts";
import { isThere, terminalEnvironment } from "./environment.ts";

const LOOK_EVERY_MS = 250;
/** What still doesn't answer by then is no longer what somebody looks at a page for. */
const GIVE_UP_MS = 10 * 60_000;

export type Start = NonNullable<ProjectStatus["start"]>;

/** How a project would start, or why it can't. */
export type Plan =
  | {
      kind: "ready";
      start: Start;
      /** Whose command it follows. */
      main: string | null;
      /** What installs its packages first, because a person chose that for its worktrees. */
      install?: string[];
    }
  /** `needed`: in a worktree, where Portmates could install them if a person chooses that. */
  | { kind: "dependencies"; missing: MissingDependencies; needed?: NeededInstall }
  /** Its portmates.json is broken, for example. Our own words, for the person. */
  | { kind: "problem"; message: string }
  | Obstacle;

/** Why a start came to nothing. Never what was printed: other users can see the page. */
export type Failure =
  /** The program that its command begins with isn't on the PATH that a terminal has. */
  | { kind: "command"; program: string }
  /** It ended by itself before it answered. */
  | { kind: "ended"; withError: boolean; afterMs: number | null }
  /** Its packages couldn't be installed. The reason is in its output. */
  | { kind: "packages" }
  /** Its command never started. The reason is in its output. */
  | { kind: "refused" };

/** A start from a project's page, until the project answers. */
export interface Attempt {
  dir: string;
  start: StartCommand;
  /** When the button was pressed. */
  at: number;
  /** When the run that came of it began, which tells it from later ones. Null until then. */
  run: number | null;
  failure: Failure | null;
}

/** What it takes to start projects from their pages. Tests pass fakes. */
export interface StartTools {
  plan(checkout: Checkout, checkouts: Checkout[]): Promise<Plan>;
  /** Resolves once it runs. Rejects with a CommandMissing, or anything else that is in its way. */
  launch(checkout: Checkout, start: StartCommand): Promise<void>;
  /** Whether one of its apps answers. */
  answers(checkout: Checkout): Promise<boolean>;
  /** Whether the other end of this connection belongs to the user whose projects these are. */
  isOwnUser(socket: Socket): Promise<boolean>;
}

export class CommandMissing extends Error {
  readonly program: string;
  constructor(program: string) {
    super("command not found");
    this.program = program;
  }
}

export interface StartsOptions {
  registry: Registry;
  isRunning: (checkout: Checkout) => boolean;
  tools: StartTools;
}

/** The starts that people asked for on the pages of projects. In memory only. */
export class Starts {
  readonly #attempts = new Map<string, Attempt>();
  readonly #options: StartsOptions;
  readonly #closed = new AbortController();

  constructor(options: StartsOptions) {
    this.#options = options;
  }

  /** The last start of this project from its page. Null once it answered, or ran since. */
  of({ name, dir, lastRun }: Checkout): Attempt | null {
    const attempt = this.#attempts.get(name);
    if (!attempt || attempt.dir !== dir) return null;
    const since = lastRun?.startedAt ?? 0;
    const isLast =
      attempt.run === null ? since < attempt.at || !attempt.failure : since === attempt.run;
    return isLast ? attempt : null;
  }

  isUnderWay(checkout: Checkout): boolean {
    return this.of(checkout)?.failure === null;
  }

  get anyUnderWay(): boolean {
    return [...this.#attempts.values()].some(({ failure }) => failure === null);
  }

  begin(checkout: Checkout, start: StartCommand): void {
    if (this.isUnderWay(checkout)) return;
    const { name, dir } = checkout;
    const attempt: Attempt = { dir, start, at: Date.now(), run: null, failure: null };
    this.#attempts.set(name, attempt);
    this.#carryOut(checkout, attempt)
      .catch((): Failure => ({ kind: "refused" }))
      .then((failure) => {
        if (failure) attempt.failure = failure;
        else if (this.#attempts.get(name) === attempt) this.#attempts.delete(name);
      });
  }

  close(): void {
    this.#closed.abort();
  }

  /** Null when it answered, or when it is no longer this start that matters. */
  async #carryOut(checkout: Checkout, attempt: Attempt): Promise<Failure | null> {
    const { registry, isRunning, tools } = this.#options;
    const { name, dir } = checkout;
    const now = async (): Promise<Checkout | undefined> => {
      const { checkouts } = await registry.read();
      return checkouts.find((one) => one.name === name && one.dir === dir);
    };
    try {
      await tools.launch(checkout, attempt.start);
    } catch (error) {
      const current = await now();
      // Somebody else was quicker, and it runs.
      if (!current || isRunning(current)) return null;
      const since = current.lastRun?.startedAt ?? 0;
      attempt.run = since >= attempt.at ? since : null;
      // Null: somebody stopped it, which is no failure.
      if (error instanceof InstallFailed) {
        return current.lastRun?.failed ? { kind: "packages" } : null;
      }
      if (error instanceof CommandMissing) return { kind: "command", program: error.program };
      return { kind: "refused" };
    }

    // From here: its packages can have taken longer than that.
    const startedAt = Date.now();
    while (Date.now() - startedAt < GIVE_UP_MS) {
      const current = await now();
      if (!current) return null;
      const { run, lastRun } = current;
      attempt.run = lastRun?.startedAt ?? null;
      if (!isRunning(current)) {
        const { startedAt = 0, endedAt, failed = false } = lastRun ?? {};
        const afterMs = endedAt === undefined ? null : endedAt - startedAt;
        return { kind: "ended", withError: failed, afterMs };
      }
      // Somebody wants it to end, so that it does is no failure.
      if (run?.stop !== undefined || (await tools.answers(current))) return null;
      await delay(LOOK_EVERY_MS, undefined, { signal: this.#closed.signal });
    }
    return null;
  }
}

/** The same steps as `portmates start`, by the same code. */
export const startTools = (registry: Registry): StartTools => ({
  async plan(checkout, checkouts) {
    try {
      const { usual, obstacle } = await planStart(checkout, checkouts);
      if (obstacle) return obstacle;
      const needed = await findInstall(checkout, checkouts);
      if (needed?.isChosen === false) {
        if (needed.busy !== null) {
          const message = `Its dependencies are being installed now, for ${needed.busy}. Reload this page after that.`;
          return { kind: "problem", message };
        }
        const { dir, command: install } = needed;
        return { kind: "dependencies", missing: { dir, install, worktree: true }, needed };
      }
      const missing = needed ? null : await missingDependencies(checkout);
      if (missing) return { kind: "dependencies", missing };
      const start = usual as Start;
      const main = start.from === "main" ? await findMain(checkout.dir, checkouts) : null;
      const install = needed && { install: needed.command };
      return { kind: "ready", start, main: main?.name ?? null, ...install };
    } catch (error) {
      if (error instanceof PortmatesError) return { kind: "problem", message: error.message };
      throw error;
    }
  },

  async launch(checkout, start) {
    const beganAt = Date.now();
    const env = await terminalEnvironment(start.cwd);
    const program = start.command[0] as string;
    if (!(await isThere(program, start.cwd, env))) throw new CommandMissing(program);
    try {
      await startInBackground(checkout, start, env);
    } catch (error) {
      const message = `It was not started from its page. ${errorText(error)}`;
      const current = (await registry.read()).checkouts.find(({ name }) => name === checkout.name);
      if (current && !isRunning(current)) {
        await noteFailure({ registry, replaceOutput }, checkout.name, start, beganAt, message);
      }
      throw error;
    }
  },

  async answers(checkout) {
    return (await silentApps(checkout)).length < checkout.ports.length;
  },

  async isOwnUser({ remotePort, localPort }) {
    if (remotePort === undefined || localPort === undefined) return false;
    const look = await readSockets(new Set([remotePort]));
    // Another user can have the same number on ::1 as this one has on 127.0.0.1. Then it
    // can't be told, and that counts as somebody else.
    const ends = (look?.sockets ?? []).filter(
      (one) => one.localPort === remotePort && one.remotePort === localPort,
    );
    return ends.length > 0 && ends.every(({ uid }) => uid === process.getuid?.());
  },
});
