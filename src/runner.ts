import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { adoptOutput, onNewLine } from "./background.ts";
import { managerOf } from "./dependencies.ts";
import {
  choosing,
  explainElsewhere,
  explainStrangePorts,
  strangePorts,
  whoseChoice,
} from "./elsewhere.ts";
import { type Extras, printable, readExtras, startExtras } from "./extras.ts";
import { Family } from "./family.ts";
import { installPackages } from "./installer.ts";
import { endLeftovers } from "./leftovers.ts";
import { answersOn, canConnect, findListeners, listenersOf } from "./listeners.ts";
import { couldBeConfigured, isBackend, watchElsewhere } from "./other-ports.ts";
import { hookDir } from "./paths.ts";
import {
  commandLines,
  cpuTimes,
  gone,
  type Known,
  listProcesses,
  markerOf,
  type ProcessInfo,
  portHolders,
  portList,
  projectProcesses,
  runIdOf,
  signalAll,
  withMarker,
} from "./processes.ts";
import { isOurProxy } from "./proxy/index.ts";
import { isAlive, isRunning } from "./registry.ts";
import { RESTART_SIGNAL } from "./restart.ts";
import {
  type Checkout,
  type Ending,
  IDLE_HOURS,
  type Listener,
  type PortMapping,
  PortmatesError,
  type Registry,
} from "./types.ts";

export interface RunOptions {
  registry: Registry;
  checkout: Checkout;
  /** The command and its arguments; "{3000}" becomes the private port for 3000. */
  command: string[];
  cwd: string;
  /** In a terminal: how it is told, and tells, that it is to run again there. */
  again?: Again;
}

export interface Again {
  /** The id of the restart that this run comes from. */
  restart?: string;
  /** Set when the run ended because it is to start again. */
  isWanted: boolean;
}

const HOOK = fileURLToPath(new URL("./hook/port-hook.cjs", import.meta.url));

/** How long a project may take to stop by itself, then after SIGTERM. */
const STOP_MS = 5_000;
const TERM_MS = 2_000;
/** How long the proxy may take to open a project's public port. */
const PROXY_MS = 2_000;
/** How long to wait between two looks at what the commands started: at first, and later. */
const FOLLOW_MS = { first: 250, last: 30_000, unsure: 1_000 };
/** How often output of an extra is noted as use of the project, at most. */
const USED_MS = 5 * 60_000;
/** How long finding the name of a program on a public port may keep the project waiting. */
const LOOK_MS = 2_000;
/** How long a server that the command left running may take to open its port, once it started. */
const OPEN_MS = 2_000;

/** Runs the command with its ports remapped. Resolves with its exit code. */
export async function runProject(options: RunOptions): Promise<number> {
  const { registry, checkout, cwd } = options;
  const [program, ...args] = options.command.map((part) => fillPorts(part, checkout.ports));
  if (!program) {
    throw new PortmatesError(
      "There is no command to run. Put it after --, like: portmates run -- bun run dev",
    );
  }
  const before = await refuseSecondRun(registry, checkout);

  const { name, ports } = checkout;
  // Before this run is recorded in place of that one: then nobody could find them again.
  const leftovers = before && (await endLeftovers(registry, before).catch(() => null));
  if (leftovers) say(leftovers);
  const background = process.env.PORTMATES_BACKGROUND === "1";
  const wanted = background ? readExtras(name) : [];
  // Listening for signals before the run is recorded, so Ctrl-C can't skip the clearing.
  const stop = new StopSignals();
  const warnings: string[] = [];
  const again = background ? undefined : options.again;
  const restart = background ? process.env.PORTMATES_RESTART : again?.restart;
  const run = {
    pid: process.pid,
    startedAt: Date.now(),
    ...(again && { canRestart: true as const }),
    ...(restart && { restart }),
  };
  try {
    await registry.setRun(name, run);
    const output = background ? adoptOutput(name) : null;
    let ending: Ending | null = null;
    try {
      await refuseBusyPorts(checkout);
      const ownGroup = listProcesses(process.pid).then(([own]) => own?.group);
      const next = {
        command: options.command,
        cwd,
        ...(wanted.length > 0 && { extras: wanted }),
      };
      const installed = await installPackages({
        ...{ registry, checkout, run, next, background, stop, say },
        group: (await ownGroup) ?? 0,
        isAsked: process.env.PORTMATES_INSTALL === "1",
      });
      if (installed === "failed") return stop.first ? exitCode(null, stop.first) : 1;
      // Nothing gets wiped in a file, and there it would only stand in front of an error.
      if (!background) sayHowToOpen(name);
      await sayStrangePorts(registry, checkout, options.command);
      for (const extra of wanted) sayWrongPorts(extra.command, ports, extra.name);
      const explained = await sayWhatIsBlocked(checkout);
      if (stop.first) {
        if (background) say(`${name} was stopped before its command started.`);
        return exitCode(null, stop.first);
      }
      const env = projectEnv(ports, run, await keepHook(), await ownGroup);
      const main = watch(await start(program, args, cwd, env, background), stop);

      let recorded: Promise<unknown> | null = null;
      const note = (noted: Parameters<Registry["noteRun"]>[2]) =>
        recorded?.then(() => registry.noteRun(name, run.pid, noted)).catch(() => {});
      const noteUse = atMostEvery(USED_MS, () => note({ usedAt: Date.now() }));
      const { PORT: _, ...extrasEnv } = env;
      const extras = await startExtras(
        wanted.map((extra) => ({
          ...extra,
          command: extra.command.map((part) => fillPorts(part, ports)),
        })),
        { cwd: checkout.dir, env: extrasEnv },
        // Only background runs are stopped when nobody uses them.
        background ? noteUse : () => {},
        (extra, how) => {
          say(`${how}. ${name} goes on without it.`);
          // One that ends earlier is in the record already.
          recorded &&= recorded.then(() =>
            registry.noteExtra(name, run.pid, extra).catch(() => {}),
          );
        },
      );
      // Only now, so that a typing mistake isn't remembered as the way to start this.
      recorded = registry
        .setRun(name, {
          ...run,
          start: next,
          background,
          ...(wanted.length > 0 && { extras: extras.states() }),
        })
        .catch((error: Error) => say(`This run won't be remembered: ${error.message}`));
      if (background) sayHowToOpen(name);

      const said = { explained, warnings };
      const { code, launched } = await supervise(
        registry,
        run,
        main,
        extras,
        checkout,
        stop,
        said,
        (elsewhere) => note({ elsewhere }),
      );
      await extras.finish();
      await recorded;
      const signal = main.failedByItself ? null : stop.first;
      ending = { failed: background && !signal && isFailure(code), ...interruption(code, signal) };
      if (background) {
        say(
          signal
            ? `${name} was stopped${await whyStopped(registry, name).catch(() => ".")}`
            : `${name} ended by itself, with code ${code}.`,
        );
      }
      if (again && stop.isRestart) {
        again.isWanted = true;
        say(`${name} starts again, as asked for with \`portmates restart\` or in the dashboard.`);
      }
      if (launched.length > 0) await sayLaunched(registry, checkout, launched).catch(() => {});
      return code;
    } finally {
      // Without an ending the command never ran: it couldn't be started, or was stopped before.
      ending ??= stop.first ? interruption(null, stop.first) : { failed: background };
      await registry.setRun(name, null, ending);
      output?.close();
      // Unless the terminal is gone.
      if (stop.first !== "SIGHUP") repeat(warnings, name);
    }
  } finally {
    stop.dispose();
  }
}

/** The end of the sentence that says so. Only a stop for not being used needs a reason. */
async function whyStopped(registry: Registry, name: string): Promise<string> {
  const { checkouts, idleHours = IDLE_HOURS } = await registry.read();
  if (checkouts.find((one) => one.name === name)?.run?.stop !== "idle") return ".";
  // Switched off since then, the number says nothing about this stop.
  const hours = idleHours > 0 ? `${idleHours} hours` : "a while";
  const time = idleHours === 1 ? "an hour" : hours;
  return `, because nobody used it for ${time}. Start it again with: portmates start ${name}`;
}

/** Calls it at once, and then again after `pause` if it was asked for in between. */
export function atMostEvery(pause: number, call: () => void): () => void {
  let timer: NodeJS.Timeout | null = null;
  let isWanted = false;
  const go = () => {
    isWanted = false;
    call();
    timer = setTimeout(() => {
      timer = null;
      if (isWanted) go();
    }, pause);
    timer.unref();
  };
  return () => {
    if (timer) isWanted = true;
    else go();
  };
}

/** Not when somebody ended the command itself: 128 + SIGHUP, SIGINT or SIGTERM. */
const isFailure = (code: number): boolean => ![0, 129, 130, 143].includes(code);

/**
 * When a Mac shuts down, every process gets the signal, and the command may end
 * before this process hears of it. So its own code counts as well.
 */
const interruption = (code: number | null, signal: NodeJS.Signals | null): Ending => ({
  interrupted: signal ? signal !== "SIGINT" : code === 129 || code === 143,
});

/** For its advice: setRun also refuses, when two runs start at the same moment. Gives the record. */
async function refuseSecondRun(
  registry: Registry,
  checkout: Checkout,
): Promise<Checkout | undefined> {
  const { checkouts } = await registry.read();
  const recorded = checkouts.find((other) => other.name === checkout.name);
  if (!recorded?.run || !isRunning(recorded)) return recorded;
  throw new PortmatesError(
    `${checkout.name} is already running (process ${recorded.run.pid}). ` +
      `Stop that one first, with: portmates stop ${checkout.name}. ` +
      "To run two copies at once, use a git worktree for the second.",
  );
}

/** Otherwise whatever is there would look like this project. */
async function refuseBusyPorts({ name, ports }: Checkout): Promise<void> {
  const busy = await Promise.all(ports.map(({ privatePort }) => answersOn(privatePort)));
  const taken = ports.find((_, index) => busy[index]);
  if (!taken) return;
  const { publicPort, privatePort } = taken;
  const holder = await holderOf(privatePort);
  throw new PortmatesError(
    `Port ${privatePort}, which ${name} needs in place of ${publicPort}, is in use by ` +
      `${holder ? describe(holder) : "another program"}. ` +
      "It may be a server left over from an earlier run. " +
      `${holder ? `Stop it with "kill ${holder.pid}"` : "Stop that program"} and try again. ` +
      `If it has to stay, "portmates forget ${name}" lets the project start over with another ` +
      "port; that also removes the logins in its project window.",
  );
}

/**
 * Programs like `bun --filter` redraw their output in place and wipe whatever
 * was printed below it. So in a terminal, this and what is known to be blocked
 * are said before the command starts.
 */
const sayHowToOpen = (name: string): void =>
  say(`Once ${name} is up, open its window with: portmates open ${name}`);

/** Gives the public ports whose problem is explained now. */
async function sayWhatIsBlocked({ name, ports }: Checkout): Promise<Set<number>> {
  const explained = new Set<number>();
  // Asking for the program's name can be slow, and the project shouldn't wait for that.
  const enough = delay(LOOK_MS, null, { ref: false });
  await Promise.all(
    ports.map(async ({ publicPort }) => {
      if (!(await answersOn(publicPort)) || (await isOurProxy(publicPort))) return;
      const holder = await Promise.race([holderOf(publicPort).catch(() => null), enough]);
      // It may also just have been the proxy, opening the port.
      if (await isOurProxy(publicPort)) return;
      say(blocked(name, publicPort, holder));
      explained.add(publicPort);
    }),
  );
  return explained;
}

/** Warnings from while the project ran may have been wiped; nothing redraws after its end. */
function repeat(warnings: string[], name: string): void {
  if (warnings.length === 0 || !process.stderr.isTTY) return;
  say(`While ${name} was running:`);
  for (const warning of warnings) say(warning);
}

const namedAddress = (name: string, port: number): string => `http://${name}.localhost:${port}`;

const blocked = (name: string, port: number, holder: Listener | null): string =>
  `${namedAddress(name, port)} won't work: port ${port} is in use by ` +
  `${holder ? describe(holder) : "another program"}.`;

/** What listens on a port. Null as well when it belongs to another user, whom lsof can't see. */
const holderOf = async (port: number): Promise<Listener | null> =>
  (await findListeners([port]))[0] ?? null;

/** A program can call itself anything, also something that moves the cursor. */
export const describe = ({ command, pid }: { command: string; pid: number }): string =>
  `${command.replace(/\p{C}/gu, "?")} (process ${pid})`;

/** Placeholders for ports the project doesn't have are left as they are. */
function fillPorts(part: string, ports: PortMapping[]): string {
  return part.replace(/\{(\d+)\}/g, (placeholder, port: string) => {
    const mapping = ports.find(({ publicPort }) => publicPort === Number(port));
    return mapping ? String(mapping.privatePort) : placeholder;
  });
}

/**
 * `portmates start` refuses such a command. Here somebody is looking at it, and braces around
 * a number can also mean something else, so it is only said.
 */
async function sayStrangePorts(
  registry: Registry,
  { dir, ports }: Checkout,
  command: string[],
): Promise<void> {
  const strange = strangePorts(command, ports);
  if (strange.length > 0) {
    try {
      const { checkouts } = await registry.read();
      return say(await explainStrangePorts(dir, command, ports, strange, checkouts));
    } catch {
      // Its portmates.json can't be read any more, for example.
    }
  }
  sayWrongPorts(command, ports);
}

/** For what isn't clearly a port, and for extras, whose commands nobody types here. */
function sayWrongPorts(command: string[], ports: PortMapping[], extra?: string): void {
  const own = ports.map(({ publicPort }) => `{${publicPort}}`);
  const used = command.flatMap((part) => part.match(/\{\d{4,5}\}/g) ?? []);
  for (const placeholder of new Set(used)) {
    if (own.includes(placeholder)) continue;
    say(
      `${extra === undefined ? "" : `${printable(extra)}: `}${placeholder} isn't one of this ` +
        `project's ports. Did you mean ${own.join(" or ")}?`,
    );
  }
}

/**
 * A project loads the hook in every Node process it starts, for as long as it runs. An
 * update of Portmates takes the program's files away, for a moment or, with pnpm, for good.
 * So it gets a copy that no update touches. One that is there is never written to: other
 * projects may be loading it.
 */
export async function keepHook(): Promise<string> {
  try {
    const hook = await readFile(HOOK);
    const hash = createHash("sha256").update(hook).digest("hex").slice(0, 16);
    const file = join(resolve(hookDir()), `port-hook-${hash}.cjs`);
    const there = await readFile(file).catch(() => null);
    if (there?.equals(hook)) return file;
    await mkdir(hookDir(), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}`;
    try {
      await writeFile(temporary, hook, { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
    return file;
  } catch {
    return HOOK; // As good, until the next update.
  }
}

/** `group`: of this process, which another program can lead, such as npm. */
function projectEnv(ports: PortMapping[], run: Known, file: string, group = 0): NodeJS.ProcessEnv {
  // Node splits NODE_OPTIONS on spaces unless quoted, and unescapes inside quotes.
  // Quotes only when needed: some tools split it themselves without knowing them.
  const hook = /[\s"\\]/.test(file) ? `"${file.replace(/["\\]/g, "\\$&")}"` : file;
  // What only this process is meant to know.
  const env = { ...process.env };
  for (const own of ["BACKGROUND", "OUTPUT", "EXTRAS", "INSTALL", "RESTART"]) {
    delete env[`PORTMATES_${own}`];
  }
  return {
    ...env,
    PORTMATES_PORTS: portList(ports),
    PORTMATES_RUN: runIdOf(run),
    PORTMATES_GROUP: String(group),
    PORT: String(ports[0]?.privatePort),
    NODE_OPTIONS: `--require ${hook} ${process.env.NODE_OPTIONS ?? ""}`.trim(),
  };
}

/**
 * The child shares this terminal and process group: prompts, colours, resizing
 * and Ctrl-C then behave as if the command had been typed without Portmates.
 */
async function start(
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  background: boolean,
): Promise<ChildProcess> {
  const folder = await stat(cwd).catch(() => null);
  if (!folder?.isDirectory()) {
    throw new PortmatesError(`Can't run in ${cwd}: there is no such folder. Check the path.`);
  }
  // In the background nobody types, but stdin mustn't end either: many programs that
  // watch files take that as the sign to quit. This pipe stays open as long as we run.
  const stdin = background ? "pipe" : "inherit";
  const child = spawn(program, args, { cwd, env, stdio: [stdin, "inherit", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error: NodeJS.ErrnoException) => reject(error));
  }).catch(async (error: NodeJS.ErrnoException) => {
    throw startError(program, args, error, await runnerFor(cwd));
  });
  return child;
}

const TOOLS: Record<string, string> = { bun: "bunx", pnpm: "pnpm exec", yarn: "yarn" };

/** Null for a project without a package.json, which has no such tools. */
async function runnerFor(dir: string): Promise<string | null> {
  const manager = await managerOf(dir);
  return manager && (TOOLS[manager] ?? "npx");
}

/** `tool`: what runs a program that is installed in the project, if it has packages. */
function startError(
  program: string,
  args: string[],
  error: NodeJS.ErrnoException,
  tool: string | null,
): Error {
  if (error.code === "ENOENT") {
    const advice =
      args.length === 0 && program.includes(" ")
        ? `Leave out the quotes: portmates run -- ${program}`
        : "Check the spelling and that it is installed." +
          (tool === null
            ? ""
            : " For a tool installed in the project, go through its package manager, " +
              `like: portmates run -- ${tool} ${program}`);
    return new PortmatesError(`Couldn't find the command "${program}". ${advice}`);
  }
  if (error.code === "EACCES") {
    return new PortmatesError(
      `Not allowed to run "${program}". Make it executable with: chmod +x ${program}`,
    );
  }
  return new PortmatesError(`Couldn't start "${program}": ${error.message}.`);
}

interface Main {
  child: ChildProcess;
  exited: Promise<number>;
  hasExited: AbortSignal;
  /** With an error, before anybody asked it to stop. */
  failedByItself: boolean;
}

/** From the moment it started, because a command can end while its extras are still starting. */
function watch(child: ChildProcess, stop: StopSignals): Main {
  const exit = new AbortController();
  const main: Main = {
    child,
    hasExited: exit.signal,
    failedByItself: false,
    exited: new Promise((resolve) => {
      child.once("exit", (code, signal) => {
        const result = exitCode(code, signal);
        main.failedByItself = !stop.first && isFailure(result);
        exit.abort();
        resolve(result);
      });
    }),
  };
  return main;
}

/** Waits for the command to end, then makes sure its extras and everything they started have too. */
async function supervise(
  registry: Registry,
  run: Known,
  { child, exited, hasExited }: Main,
  extras: Extras,
  checkout: Checkout,
  stop: StopSignals,
  said: Said,
  noteElsewhere: (ports: number[]) => void,
): Promise<{ code: number; launched: Launched[] }> {
  const roots = [child.pid as number, ...extras.pids];
  const family = new Family(run, roots);
  let looked: Promise<unknown> = Promise.resolve();
  const list = async () => withoutOthers(await listProcesses(), registry);
  const look = async (known?: Known[]) => {
    const at = performance.now();
    const all = await list();
    family.note(all, at);
    return projectProcesses(all, process.pid, roots, checkout.ports, known);
  };
  /** One after the other, because an older list must not come after a newer one. */
  const processes = (known?: Known[]) => {
    const own = looked.then(() => look(known));
    looked = own.catch(() => {});
    return own;
  };
  void report(checkout, processes, said, hasExited).catch(() => {
    // Only messages: never a reason to disturb the project.
  });

  const search = new AbortController();
  let explained = 0;
  void watchElsewhere(
    {
      checkout,
      commandLines,
      cpuTimes,
      // Not below its extras: those are known not to be the app.
      processes: async () => {
        const main = [child.pid as number];
        return projectProcesses(await list(), process.pid, main, checkout.ports);
      },
      onChange: (ports, silent) => {
        noteElsewhere(ports);
        // Once for each: more ports can join it while everything starts.
        const [likely] = ports;
        if (likely === undefined || likely === explained) return;
        explained = likely;
        void registry
          .read()
          .then(({ checkouts }) => explainElsewhere(checkout, silent, ports, checkouts))
          .then((text) => {
            if (search.signal.aborted) return;
            warn(said, `${text}\nWith that in place, stop ${checkout.name} and start it again.`);
          })
          .catch(() => {});
      },
    },
    search.signal,
  ).catch(() => {
    // As above.
  });

  void follow(family, processes, search.signal).catch(() => {
    // It ended.
  });

  await Promise.race([exited, stop.received(1)]);
  search.abort();
  extras.expectEnd();
  // Processes whose parent ends move away from the tree, so note them all first.
  const own = await processes();
  const known: Known[] = [...own, ...family.members];
  if (!own.some(({ pid }) => pid === child.pid)) {
    known.push(...(await portHolders(checkout.ports, markerOf(checkout.ports)).catch(() => [])));
    // Killed or crashed. One that was asked to end could do that itself, and a daemon
    // that it started just before may stay.
    if (!stop.first && (await exited) !== 0) known.push(...(await lostBy(family, run, list)));
  }
  const isOwnEnd = !stop.first && endedByItself(await exited);
  const mine = isOwnEnd ? await launchedBy(run, known, extras.pids, list).catch(() => []) : [];
  // Before anything is ended: afterwards nobody can tell what it did.
  const listening = await listeningOf(mine, checkout.ports);
  if (stop.first && stop.first !== "SIGTERM" && !hasExited.aborted) {
    // A terminal sends these to the whole group, and programs like bun count on that.
    if (!inTerminal()) signalAll(known, stop.first);
  } else {
    if (stop.first) child.kill("SIGTERM");
    extras.terminate();
  }
  // At the same time, because whoever stops a project waits only so long.
  await Promise.race([
    Promise.all([exited, extras.ended]),
    stop.received(2),
    delay(STOP_MS, null, { ref: false }),
  ]);
  for (const [signal, patience, impatience] of [
    ["SIGTERM", TERM_MS, stop.received(3)],
    ["SIGKILL", TERM_MS, new Promise<void>(() => {})],
  ] as const) {
    const left = await processes(known);
    if (left.length === 0) break;
    signalAll(left, signal);
    await Promise.race([
      gone(
        left.map(({ pid }) => pid),
        patience,
      ),
      impatience,
    ]);
  }
  // What the command left on purpose goes on, and may need a moment before it listens.
  const ended = new Set(known.map(({ pid }) => pid));
  const staying = mine.filter(({ pid }) => !ended.has(pid));
  const deadline = Math.max(...staying.map(({ startedAt }) => startedAt)) + 1_000 + OPEN_MS;
  while (staying.length > 0 && !stop.first) {
    const now = await listeningOf(staying, checkout.ports);
    const isLast = Date.now() > deadline || !staying.some(({ pid }) => isAlive(pid));
    if (now.length === 0 && !isLast) {
      await Promise.race([delay(100), stop.received(1)]);
      continue;
    }
    listening.push(...now.filter(({ pid }) => !listening.some((one) => one.pid === pid)));
    break;
  }
  const code = await exited;
  const usual = checkout.ports.map(({ publicPort }) => publicPort);
  const launched = listening
    // With an error while its server was in its place: that is a crash, not a launcher.
    .filter(({ ports }) => code === 0 || !ports.some((port) => usual.includes(port)))
    .map((one) => ({ ...one, isUp: isAlive(one.pid) }))
    .filter(({ pid, isUp }) => isUp || ended.has(pid));
  return { code, launched };
}

/** A program that the command had started and that listened when the command ended, or soon after. */
interface Launched {
  pid: number;
  command: string;
  /** The project's own ones as it knows them: 3000, not 42000. */
  ports: number[];
  /** It goes on, although the run is over. */
  isUp: boolean;
}

/** Not by a signal, as when it was killed or when the Mac shuts down. */
const endedByItself = (code: number): boolean => code < 128;

/**
 * What this run had started and is still there: what it is about to end, and what moved away
 * from it. Without the extras, which are known not to be the app, and what is below them.
 */
async function launchedBy(
  run: Known,
  known: Known[],
  extras: number[],
  list: () => Promise<ProcessInfo[]>,
): Promise<ProcessInfo[]> {
  const all = (await list()).filter(({ zombie }) => !zombie);
  // Starts are in whole seconds.
  const later = all.filter(
    ({ pid, startedAt }) => pid !== run.pid && startedAt + 1_000 > run.startedAt,
  );
  const marked = await withMarker(later, `PORTMATES_RUN=${runIdOf(run)}`);
  const pids = new Set([...known, ...marked].map(({ pid }) => pid));
  const beside = new Set(extras);
  for (let size = -1; size !== beside.size; ) {
    size = beside.size;
    for (const { pid, parent } of all) if (beside.has(parent)) beside.add(pid);
  }
  return later.filter((one) => pids.has(one.pid) && !beside.has(one.pid) && !isBackend(one));
}

/** Which of these listen where an app could be. */
async function listeningOf(
  processes: ProcessInfo[],
  ports: PortMapping[],
): Promise<Omit<Launched, "isUp">[]> {
  const found = new Map<number, { pid: number; command: string; ports: number[] }>();
  // Only for a message: never a reason to disturb the end of the run.
  const listeners = await listenersOf(processes.map(({ pid }) => pid)).catch(() => []);
  for (const { pid, command, port } of listeners) {
    const own = ports.find(({ privatePort }) => privatePort === port)?.publicPort;
    if (own === undefined && !couldBeConfigured(port)) continue;
    const one = found.get(pid) ?? { pid, command, ports: [] };
    one.ports = [...new Set([...one.ports, own ?? port])];
    found.set(pid, one);
  }
  return [...found.values()];
}

/**
 * For a start command that launches the server and ends. On one line, because only the last
 * lines of the output are quoted when a start fails.
 */
async function sayLaunched(
  registry: Registry,
  { name, dir, ports }: Checkout,
  launched: Launched[],
): Promise<void> {
  const who = (some: Launched[]) =>
    some.map((one) => `${describe(one)} on port ${one.ports.join(" and ")}`).join(", ");
  const up = launched.filter(({ isUp }) => isUp);
  const down = launched.filter(({ isUp }) => !isUp);
  const parts: string[] = [];
  if (down.length > 0) {
    parts.push(
      `When the command of ${name} ended, something it had started was listening: ${who(down)}. ` +
        "That doesn't go on either, because a project ends with its command.",
    );
  }
  if (up.length > 0) {
    const pids = up.map(({ pid }) => pid).join(" ");
    parts.push(
      `The command of ${name} ended, but something it had started goes on: ${who(up)}. ` +
        `Portmates doesn't look after that. Stop it with \`kill ${pids}\`.`,
    );
  }
  const [port, ...others] = [...new Set(launched.flatMap((one) => one.ports))];
  const isOwn = ports.some(({ publicPort }) => publicPort === port);
  let first = "";
  if (port !== undefined && others.length === 0 && !isOwn && ports.length === 1) {
    const { checkouts } = await registry.read();
    const choice = await whoseChoice(dir, checkouts);
    first = choice.file
      ? `change the port in ${printable(choice.file)} to ${port}, and `
      : `choose its port with \`${choosing(choice.name ?? name, port)}\`, and `;
  }
  parts.push(
    `If that is the project's server, ${first}start the command that keeps running, not one ` +
      `that launches it: portmates start ${name} -- <command>`,
  );
  say(parts.join(" "));
}

/** Keeps up with what the commands start, until `signal`. Often at first, when most of it does. */
async function follow(
  family: Family,
  look: () => Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  for (let pause = FOLLOW_MS.first; ; pause = Math.min(pause * 2, FOLLOW_MS.last)) {
    await delay(family.isUnsure ? Math.min(pause, FOLLOW_MS.unsure) : pause, undefined, { signal });
    await look();
  }
}

/**
 * Leaves out projects that run in the background, with all that is below them. When a
 * project's own command started one, it is below that, but it has to outlive it.
 */
async function withoutOthers(all: ProcessInfo[], registry: Registry): Promise<ProcessInfo[]> {
  // Read after the list was made: a run is recorded only a moment after it starts.
  const { checkouts } = await registry.read().catch(() => ({ checkouts: [] as Checkout[] }));
  const began = new Map(checkouts.map(({ run }) => [run?.pid, run?.startedAt ?? 0]));
  began.delete(process.pid);
  const others = new Set(
    all
      // In the background each has a group of its own. A later process with the same
      // number started after the run did.
      .filter(({ pid, group, startedAt }) => group === pid && startedAt <= (began.get(pid) ?? -1))
      .map(({ pid }) => pid),
  );
  if (others.size === 0) return all;
  for (let size = -1; size !== others.size; ) {
    size = others.size;
    // This run can itself be below another project.
    for (const { pid, parent } of all) {
      if (others.has(parent) && pid !== process.pid) others.add(pid);
    }
  }
  return all.filter(({ pid }) => !others.has(pid));
}

/** What the command started after the run last looked. */
async function lostBy(
  family: Family,
  run: Known,
  list: () => Promise<ProcessInfo[]>,
): Promise<Known[]> {
  const at = performance.now();
  const newcomers = family.newcomers(await list(), at);
  return family.lost(newcomers, await withMarker(newcomers, `PORTMATES_RUN=${runIdOf(run)}`));
}

const inTerminal = (): boolean =>
  Boolean(process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY);

const exitCode = (code: number | null, signal: NodeJS.Signals | null): number =>
  code ?? 128 + (signal ? constants.signals[signal] : 0);

/** Keeps this process alive through signals, and lets the run wait for the nth one. */
class StopSignals {
  static readonly #names = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  first: NodeJS.Signals | null = null;
  /** It is only to end so that it can start again, and nobody asked for more than that since. */
  isRestart = false;
  #count = 0;
  #waiting: { count: number; resolve: () => void }[] = [];

  constructor() {
    for (const name of StopSignals.#names) process.on(name, this.#receive);
    process.on(RESTART_SIGNAL, this.#restart);
  }

  received(count: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.#count >= count) resolve();
      else this.#waiting.push({ count, resolve });
    });
  }

  dispose(): void {
    for (const name of StopSignals.#names) process.off(name, this.#receive);
    process.off(RESTART_SIGNAL, this.#restart);
  }

  /** Ends the project as `portmates stop` does. One that ends already doesn't start again. */
  #restart = (): void => {
    if (this.first) return;
    this.#receive("SIGTERM");
    this.isRestart = true;
  };

  #receive = (signal: NodeJS.Signals): void => {
    this.isRestart = false;
    // Another Ctrl-C means "hurry". Another SIGTERM is only `portmates stop` asking twice.
    if (this.first && signal === "SIGTERM") return;
    this.first ??= signal;
    this.#count += 1;
    for (const { count, resolve } of this.#waiting) if (this.#count >= count) resolve();
  };
}

interface Said {
  /** Public ports whose problem was explained before the command started. */
  explained: Set<number>;
  /** What was said since, to repeat at the end. */
  warnings: string[];
}

/** Says when each app can be reached, or that its server didn't move. Ends with `signal`. */
async function report(
  checkout: Checkout,
  processes: () => Promise<{ pid: number }[]>,
  said: Said,
  signal: AbortSignal,
): Promise<void> {
  let waiting = checkout.ports;
  let pause = 100;
  let lookPause = 500;
  let nextLook = 0;
  while (waiting.length > 0) {
    await delay(pause, undefined, { signal });
    pause = Math.min(pause * 1.1, 1_000);

    const answers = await Promise.all(
      waiting.map(({ privatePort }) => canConnect(privatePort, "127.0.0.1")),
    );
    // Most of what the project needs is there now, so this is a good moment to look.
    if (answers.includes(true)) await processes();
    if (signal.aborted) return;
    for (const mapping of waiting.filter((_, index) => answers[index])) {
      // Not awaited: the other apps shouldn't wait for this one's proxy.
      void reportAddress(checkout, mapping, said, signal).catch(() => {});
    }
    waiting = waiting.filter((_, index) => !answers[index]);

    // lsof is slow, so it runs less and less often, and only if there is something to find.
    if (Date.now() < nextLook) continue;
    const taken = await Promise.all(waiting.map(({ publicPort }) => answersOn(publicPort)));
    const suspects = waiting.filter((_, index) => taken[index]);
    if (suspects.length === 0) continue;
    const listeners = await findListeners(suspects.map(({ publicPort }) => publicPort));
    const own = new Set((await processes()).map(({ pid }) => pid));
    if (signal.aborted) return;
    for (const { pid, command, port } of listeners) {
      if (!own.has(pid) || !waiting.some(({ publicPort }) => publicPort === port)) continue;
      waiting = waiting.filter(({ publicPort }) => publicPort !== port);
      warn(
        said,
        `${checkout.name} is using port ${port} itself, so it can't share it with other projects.`,
        `Portmates moves Node servers by itself, but not this one (${command}, process ${pid}).`,
        `Put {${port}} where its port goes, like: portmates run -- wrangler dev --port {${port}}`,
      );
    }
    nextLook = Date.now() + lookPause;
    lookPause = Math.min(lookPause * 2, 60_000);
  }
}

/** Offers the named address once the proxy serves it, or says what is in its way. */
async function reportAddress(
  checkout: Checkout,
  { app, publicPort }: PortMapping,
  said: Said,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + PROXY_MS;
  while (!(await isOurProxy(publicPort))) {
    signal.throwIfAborted();
    if (Date.now() < deadline) {
      await delay(200, undefined, { signal });
      continue;
    }
    // With nobody there the proxy didn't start, which `portmates run` reports itself.
    if (said.explained.has(publicPort) || !(await answersOn(publicPort))) return;
    const holder = await holderOf(publicPort);
    // Asked once more, so the proxy can't be blamed itself.
    if (await isOurProxy(publicPort)) break;
    signal.throwIfAborted();
    return warn(said, blocked(checkout.name, publicPort, holder));
  }
  if (signal.aborted) return;
  const name = checkout.ports.length > 1 ? `${checkout.name} (${app})` : checkout.name;
  say(`${name} is ready at ${namedAddress(checkout.name, publicPort)}`);
}

function warn(said: Said, ...lines: string[]): void {
  for (const line of lines) say(line);
  said.warnings.push(...lines);
}

/** On stderr, so a command's own output can still be piped. */
const say = (message: string): void => {
  process.stderr.write(`${onNewLine()}portmates: ${message}\n`);
};
