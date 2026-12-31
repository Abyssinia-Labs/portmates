import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { chmod, type FileHandle, mkdir, open, readFile, rename, stat } from "node:fs/promises";
import { connect } from "node:net";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type AppConfig,
  findProject,
  isMissing,
  isObject,
  isPort,
  isPrivatePort,
  isPublicPort,
  numbered,
  PRIVATE_PORTS,
  type Project,
  portsOf,
  RESERVED_NAME,
  toLabel,
} from "./config.ts";
import { home, registryFile } from "./paths.ts";
import { isBetween, isRestart, refuseEnded } from "./restart.ts";
import {
  type Checkout,
  type Ending,
  IDLE_HOURS,
  type Installed,
  type PlainLocalhost,
  type PortMapping,
  PortmatesError,
  type Registry,
  type RegistryState,
  type RunInstall,
  type Setup,
  type StartCommand,
  type StopReason,
} from "./types.ts";

export function openRegistry(): Registry {
  return {
    read: readState,

    async ensure(dir) {
      const project = await findProject(dir);
      return change(async (state) => {
        const { apps } = portsOf(project, state.checkouts);
        const known = state.checkouts.find((checkout) => checkout.dir === project.dir);
        if (!known) {
          const checkout: Checkout = {
            name: nameFor(project, state),
            dir: project.dir,
            ...(project.mainDir !== undefined && { mainDir: project.mainDir }),
            ports: await assignPorts(apps, [], state),
            registeredAt: Date.now(),
            run: null,
          };
          state.checkouts.push(checkout);
          return checkout;
        }
        if (project.mainDir === undefined) delete known.mainDir;
        else known.mainDir = project.mainDir;
        // A running project keeps the ports it was started with; edits apply at its next run.
        if (!isRunning(known)) {
          known.ports = await assignPorts(apps, known.ports, state);
        }
        return known;
      });
    },

    setRun: (name, run, ending = {}) =>
      change((state) => {
        const checkout = find(state, name);
        const current = checkout.run;
        if (run && current && current.pid !== run.pid && isRunning(checkout)) {
          throw new PortmatesError(
            `${name} is already running (process ${current.pid}). Stop that one first.`,
          );
        }
        if (run === null) {
          if (current) settle(checkout, current, ending, state);
          checkout.run = null;
          return;
        }
        const isSame = current?.pid === run.pid && current.startedAt === run.startedAt;
        if (!isSame && run.restart !== undefined) refuseEnded(checkout, run.restart);
        else if (!isSame) delete checkout.restart;
        // Its process is gone without having said how it ended: a power cut, for example.
        if (current && !isSame) settle(checkout, current, null, state);
        checkout.run = { ...run };
        // Something may have been noted about it before its command had started.
        if (isSame) {
          const { stop, usedAt, elsewhere, install } = current;
          checkout.run = {
            ...(stop !== undefined && { stop }),
            ...(usedAt !== undefined && { usedAt }),
            ...(elsewhere !== undefined && { elsewhere }),
            ...(install !== undefined && { install }),
            ...run,
          };
        }
        if (run.start) {
          const { startedAt, background = false } = run;
          checkout.lastRun = { ...startOf(run.start), startedAt, background, failed: false };
        }
      }),

    noteStop: (name, pid, stop) =>
      change((state) => {
        const checkout = find(state, name);
        const { run } = checkout;
        if (run?.pid !== pid) return;
        // Somebody who stops it doesn't want it to come back.
        if (stop !== "idle") delete checkout.restart;
        // What a person asked for goes before "idle", and one that they stopped alone stays
        // stopped, even if they then stop all others.
        const rank = (reason?: StopReason) =>
          reason === undefined ? 0 : { idle: 1, all: 2, one: 3 }[reason];
        if (rank(stop) > rank(run.stop)) run.stop = stop;
      }),

    noteExtra: (name, pid, extra) =>
      change((state) => {
        const { run } = find(state, name);
        if (run?.pid !== pid) return;
        const extras = run.extras ?? [];
        const known = extras.some((other) => other.name === extra.name);
        run.extras = known
          ? extras.map((other) => (other.name === extra.name ? extra : other))
          : [...extras, extra];
      }),

    noteRun: (name, pid, { usedAt, elsewhere }) =>
      change((state) => {
        const { run } = find(state, name);
        if (run?.pid !== pid) return;
        if (isTime(usedAt)) run.usedAt = usedAt;
        // What portmates.json can't name is of no help there.
        if (elsewhere) run.elsewhere = [...new Set(elsewhere)].filter(isPublicPort);
      }),

    setKeepOn: (name, keepOn) =>
      change((state) => {
        const checkout = find(state, name);
        if (keepOn) checkout.keepOn = true;
        else delete checkout.keepOn;
      }),

    setAutostart: (name, autostart) =>
      change((state) => {
        const checkout = find(state, name);
        if (autostart) checkout.autostart = true;
        else delete checkout.autostart;
      }),

    setIdleHours: (hours) =>
      change((state) => {
        if (hours === null) {
          delete state.idleHours;
          return;
        }
        if (!isHours(hours)) {
          throw new PortmatesError(
            "The time after which an unused project is stopped has to be a number of hours, " +
              "or 0 for never. Nothing was changed.",
          );
        }
        state.idleHours = hours;
      }),

    setRestart: (name, decide) =>
      change((state) => {
        const checkout = find(state, name);
        const restart = decide(checkout);
        if (restart) checkout.restart = restart;
        else delete checkout.restart;
      }),

    setSetup: (name, { start, extras }) =>
      change((state) => {
        const checkout = find(state, name);
        if (!start && extras.length === 0) {
          delete checkout.setup;
          return;
        }
        const setup: Setup = {
          ...(start && { start: { command: start.command, cwd: start.cwd } }),
          extras: extras.map(({ name, command }) => ({ name, command })),
        };
        // Reading would drop it without a word.
        if (!isSetup(setup)) {
          throw new PortmatesError(
            `That can't be what starts for ${name}: each extra needs a name of its own, and ` +
              "every command at least one word. Nothing was changed.",
          );
        }
        checkout.setup = setup;
      }),

    setWorktreeScript: (name, script) =>
      change((state) => {
        const checkout = find(state, name);
        if (script === null) delete checkout.worktreeScript;
        else if (isScriptName(script)) checkout.worktreeScript = script;
        else {
          throw new PortmatesError(
            `That can't be a script for the worktrees of ${name}. Nothing was changed.`,
          );
        }
      }),

    setInstallInWorktrees: (name, install) =>
      change((state) => {
        const checkout = find(state, name);
        if (install) checkout.installInWorktrees = true;
        else delete checkout.installInWorktrees;
      }),

    setCleanUp: (name, cleanUp) =>
      change((state) => {
        const checkout = find(state, name);
        if (cleanUp) checkout.cleanUp = true;
        else delete checkout.cleanUp;
      }),

    noteInstalling: (name, pid, install, background) =>
      change((state) => {
        const checkout = find(state, name);
        const { run } = checkout;
        if (run?.pid !== pid) return false;
        const isBusy = state.checkouts.some(
          (other) => other !== checkout && isInstallingIn(other, install.dir),
        );
        run.install = { ...install, ...(isBusy && { waits: true as const }) };
        if (background) {
          run.background = true;
          // Already now, so that one that is cut off here counts like any other that was.
          const { startedAt } = run;
          checkout.lastRun = { ...startOf(install.next), startedAt, background, failed: false };
        }
        // Until it is done, whatever is there counts as half an install.
        if (!isBusy) noteLast(state, checkout, { dir: install.dir, at: install.startedAt });
        return !isBusy;
      }),

    noteInstalled: (name, pid, { isReady, installed }) =>
      change((state) => {
        const checkout = find(state, name);
        if (installed) noteLast(state, checkout, installed);
        const { run } = checkout;
        if (isReady && run?.pid === pid && run.install) {
          const { waits: _, ...install } = run.install;
          run.install = { ...install, endedAt: Date.now() };
        }
      }),

    setPort: (name, port) =>
      change(async (state) => {
        const checkout = find(state, name);
        if (port === null) delete checkout.chosenPort;
        else if (isPublicPort(port)) checkout.chosenPort = port;
        else throw new PortmatesError(`${port} can't be a project's port. Nothing was changed.`);
        if (isRunning(checkout)) return;
        // Now rather than at the next run, so that lists show it.
        const project = await findProject(checkout.dir);
        if (project.dir !== checkout.dir) return;
        const { apps } = portsOf(project, state.checkouts);
        checkout.ports = await assignPorts(apps, checkout.ports, state);
      }),

    setDefault: (name, ports) =>
      change((state) => {
        if (name === null) endPlain(state, ports);
        else givePlain(state, find(state, name));
      }),

    releasePorts: () =>
      change((state) => {
        state.portsReleasedAt = Date.now();
      }),

    remove: (name) =>
      change((state) => {
        const checkout = find(state, name);
        if (isRunning(checkout) || isBetween(checkout)) {
          throw new PortmatesError(`${name} is running. Stop it before removing it.`);
        }
        state.checkouts = state.checkouts.filter((other) => other !== checkout);
      }),
  };
}

type Run = NonNullable<Checkout["run"]>;

/** Whether a running project still installs its packages, or waits for another that does. */
export const isInstalling = ({ run }: Pick<Checkout, "run">): boolean =>
  run?.install !== undefined && run.install.endedAt === undefined;

/** When the command of a run could begin, which is what waiting for its server counts from. */
export const beganAt = (run: Run): number => run.install?.endedAt ?? run.startedAt;

/** Whether a run installs packages now: for this folder, and not only waiting for another. */
export function isInstallingIn(checkout: Checkout, dir: string): boolean {
  const install = checkout.run?.install;
  if (install?.dir !== dir || install.waits || install.endedAt !== undefined) return false;
  return isRunning(checkout);
}

/** Two projects in one worktree can share a folder with packages. Only the last install counts. */
function noteLast({ checkouts }: RegistryState, checkout: Checkout, installed: Installed): void {
  for (const other of checkouts) {
    if (other.installed?.dir === installed.dir) delete other.installed;
  }
  checkout.installed = installed;
}

/** Without `ports`: on all. */
function endPlain(state: RegistryState, ports?: number[]): void {
  const { plainLocalhost = [] } = state;
  state.plainLocalhost = ports ? plainLocalhost.filter(({ port }) => !ports.includes(port)) : [];
}

function givePlain(state: RegistryState, { name, ports }: Checkout): void {
  const its = ports.map(({ publicPort }) => publicPort);
  endPlain(state, its);
  state.plainLocalhost?.push(...its.map((port) => ({ port, name })));
}

/**
 * An older Portmates leaves the list as it is and only changes `defaultName`. So when
 * that isn't the latest choice, somebody made or ended a choice there since. This also
 * takes over the one choice of a registry from before there was a list.
 */
function takeOverDefault(state: RegistryState): void {
  const { plainLocalhost, defaultName } = state;
  const isList = Array.isArray(plainLocalhost);
  const choices: PlainLocalhost[] = isList ? plainLocalhost.filter(isChoice) : [];
  state.plainLocalhost = choices;
  const latest = choices.at(-1)?.name ?? null;
  if (defaultName === latest) return;
  if (defaultName === null) {
    state.plainLocalhost = choices.filter(({ name }) => name !== latest);
    return;
  }
  const checkout = state.checkouts.find(({ name }) => name === defaultName);
  if (checkout) givePlain(state, checkout);
}

/** Leaves out choices for a project that is gone, or for a port that it no longer has. */
function tidyPlain(state: RegistryState): void {
  const has = ({ port, name }: PlainLocalhost) =>
    state.checkouts.some(
      (checkout) =>
        checkout.name === name && checkout.ports.some(({ publicPort }) => publicPort === port),
    );
  // The later of two for one port counts.
  const byPort = new Map((state.plainLocalhost ?? []).filter(has).map((one) => [one.port, one]));
  const choices = (state.plainLocalhost ?? []).filter((one) => byPort.get(one.port) === one);
  if (choices.length > 0) state.plainLocalhost = choices;
  else delete state.plainLocalhost;
  state.defaultName = choices.at(-1)?.name ?? null;
}

/** Only what is meant to be kept, and no empty list. */
export const startOf = ({ command, cwd, extras = [] }: StartCommand): StartCommand => ({
  command,
  cwd,
  ...(extras.length > 0 && { extras }),
});

/** Keeps in `lastRun` how a run ended. Null: nobody was there to say it. */
function settle(checkout: Checkout, run: Run, ending: Ending | null, state: RegistryState): void {
  const { idleHours = IDLE_HOURS } = state;
  const { lastRun } = checkout;
  // One that never got to its command, or to its packages, isn't the last run.
  if (lastRun?.startedAt !== run.startedAt) return;
  // Whatever its command made of being stopped, it was Portmates that ended it.
  const idle = run.stop === "idle";
  const failed = ending?.failed === true && !idle;
  lastRun.failed = failed && lastRun.background;
  if (ending) lastRun.endedAt = Date.now();
  const cutOff = ending === null || ending.interrupted === true;
  if (!failed && (run.stop === "all" || (cutOff && !run.stop))) lastRun.resume = true;
  else delete lastRun.resume;
  if (idle) lastRun.idle = true;
  else delete lastRun.idle;
  // Not before endedAt, or it would be about an earlier run.
  if (run.stop === "one" || run.stop === "all") state.portsReleasedAt = Date.now();
  // Switched off since then, the setting says nothing about this stop.
  if (idle && idleHours > 0) lastRun.idleHours = idleHours;
  else delete lastRun.idleHours;
}

/** The last run, when it is still recorded although its process is gone. For one that isn't running. */
const cutOffRun = ({ run, lastRun }: Checkout): Run | null =>
  run !== null && run.startedAt === lastRun?.startedAt ? run : null;

/** Whether `portmates resume` starts it, as far as the registry can tell. For one that isn't running. */
export function wantsResume(checkout: Checkout): boolean {
  const cutOff = cutOffRun(checkout);
  if (cutOff) return cutOff.stop === undefined || cutOff.stop === "all";
  return checkout.lastRun?.resume === true;
}

/** Whether Portmates stopped it because nobody used it. For one that isn't running. */
export function wasIdle(checkout: Checkout): boolean {
  const cutOff = cutOffRun(checkout);
  return cutOff ? cutOff.stop === "idle" : checkout.lastRun?.idle === true;
}

const VERDICT_MS = 2000;
const verdicts = new Map<string, { running: boolean; until: number }>();

/** Whether the checkout's `portmates run` process is alive. */
export function isRunning(checkout: Checkout): boolean {
  const { run } = checkout;
  if (run === null) return false;
  const key = `${run.pid} ${run.startedAt}`;
  if (!isAlive(run.pid)) {
    verdicts.delete(key);
    return false;
  }
  // Something has that pid, but it may be a later process that was given the
  // same number. Asking `ps` takes a few milliseconds and the proxy asks on
  // every request, so the answer is kept briefly.
  const now = performance.now();
  const known = verdicts.get(key);
  if (known && known.until > now) return known.running;
  const running = startedBy(run.pid, run.startedAt);
  verdicts.set(key, { running, until: now + VERDICT_MS });
  return running;
}

/** Longer than the pause between two looks, and far too short for a pid to come round again. */
const WATCH_GAP_MS = 10_000;
const NOT_OURS_MS = 60_000;

/**
 * An isRunning for asking every few seconds. It needs `ps` once per run: a
 * process that was ours a moment ago and is still there is still ours.
 */
export function watchRunning(
  check: (checkout: Checkout) => boolean = isRunning,
): (checkout: Checkout) => boolean {
  const verdicts = new Map<string, { running: boolean; until: number }>();
  return (checkout) => {
    const { run } = checkout;
    if (run === null) return false;
    const key = `${run.pid} ${run.startedAt}`;
    const now = performance.now();
    const known = verdicts.get(key);
    if (known && known.until > now && isAlive(run.pid)) {
      if (known.running) known.until = now + WATCH_GAP_MS;
      return known.running;
    }
    const running = check(checkout);
    verdicts.set(key, { running, until: now + (running ? WATCH_GAP_MS : NOT_OURS_MS) });
    return running;
  };
}

/** Whether any process has this pid, someone else's included. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function startedBy(pid: number, time: number): boolean {
  let line: string;
  try {
    line = execFileSync("/bin/ps", ["-o", "stat=,lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return false; // ps found no such process.
  }
  const [, status = "", started = ""] = /^\s*(\S+)\s+(.+?)\s*$/.exec(line) ?? [];
  // Z: it has exited and only waits for its parent to notice.
  return !status.startsWith("Z") && Date.parse(`${started} UTC`) <= time + 1000;
}

function find(state: RegistryState, name: string): Checkout {
  const checkout = state.checkouts.find((other) => other.name === name);
  if (checkout) return checkout;
  throw new PortmatesError(
    `There is no project called "${name}". Run \`portmates list\` to see them all.`,
  );
}

/** The name a project has in the registry, or would get if it were registered now. */
export function nameFor(project: Project, state: RegistryState): string {
  const known = state.checkouts.find((checkout) => checkout.dir === project.dir);
  return known?.name ?? freeName(project.name, state);
}

function freeName(wanted: string, state: RegistryState): string {
  const taken = new Set([RESERVED_NAME, ...state.checkouts.map((checkout) => checkout.name)]);
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = numbered(wanted, n);
  return name;
}

/**
 * Keeps the private port of every app that had one. The public port decides,
 * because that is what an open project window has mapped; an app that moved to
 * another public port is recognised by its name.
 */
async function assignPorts(
  apps: AppConfig[],
  current: PortMapping[],
  state: RegistryState,
): Promise<PortMapping[]> {
  const kept = new Map<AppConfig, number>();
  const left = new Set(current);
  const keep = (same: (app: AppConfig, mapping: PortMapping) => boolean) => {
    for (const app of apps) {
      const mapping = kept.has(app) ? undefined : [...left].find((old) => same(app, old));
      if (!mapping) continue;
      kept.set(app, mapping.privatePort);
      left.delete(mapping);
    }
  };
  keep((app, old) => app.publicPort === old.publicPort);
  keep((app, old) => app.app === old.app);

  const taken = new Set(
    [...current, ...state.checkouts.flatMap((checkout) => checkout.ports)].map(
      (mapping) => mapping.privatePort,
    ),
  );
  const ports: PortMapping[] = [];
  for (const app of apps) {
    const privatePort = kept.get(app) ?? (await freePort(taken));
    taken.add(privatePort);
    ports.push({ ...app, privatePort });
  }
  return ports;
}

async function freePort(taken: Set<number>): Promise<number> {
  for (let port = PRIVATE_PORTS.first; port <= PRIVATE_PORTS.last; port++) {
    if (!taken.has(port) && !(await inUse(port))) return port;
  }
  throw new PortmatesError(
    `All private ports (${PRIVATE_PORTS.first}-${PRIVATE_PORTS.last}) are taken. ` +
      "Free some with `portmates forget <name>`; `portmates doctor` lists projects whose folder is gone.",
  );
}

/**
 * Asks by connecting: on macOS, binding 127.0.0.1 succeeds even when another
 * process already listens on every interface.
 */
async function inUse(port: number): Promise<boolean> {
  const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => probe(host, port)));
  return answers.some((answer) => answer !== "closed");
}

/** Silent: neither accepted nor refused in time, so something is there but too busy. */
export function probe(host: string, port: number): Promise<"open" | "closed" | "silent"> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answer: "open" | "closed" | "silent") => {
      socket.destroy();
      resolve(answer);
    };
    // Nobody waits for this in the usual case: a port on this Mac accepts or refuses at once.
    socket.setTimeout(2000, () => done("silent"));
    socket.once("connect", () => done("open"));
    socket.once("error", () => done("closed"));
  });
}

async function readState(): Promise<RegistryState> {
  const file = registryFile();
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return { version: 1, checkouts: [], defaultName: null };
    throw error;
  }

  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    throw damaged(file, "isn't valid JSON");
  }
  if (isObject(state) && typeof state.version === "number" && state.version > 1) {
    throw new PortmatesError(
      `${file} was written by a newer version of Portmates. Update Portmates and try again.`,
    );
  }
  if (!isState(state)) throw damaged(file, "doesn't have the expected contents");
  if (state.idleHours !== undefined && !isHours(state.idleHours)) delete state.idleHours;
  if (state.portsReleasedAt !== undefined && !isTime(state.portsReleasedAt)) {
    delete state.portsReleasedAt;
  }
  for (const checkout of state.checkouts) dropNonsense(checkout);
  takeOverDefault(state);
  tidyPlain(state);
  return state;
}

const damaged = (file: string, problem: string) =>
  new PortmatesError(
    `Portmates' registry ${problem}, so nothing was changed: ${file}\n` +
      "Repair the file, or rename it to start over. Projects are then registered again " +
      "at their next run, possibly with other names and ports.",
  );

/** Names become folder names under profiles/, which `forget` deletes, so they are checked too. */
function isState(value: unknown): value is RegistryState {
  return (
    isObject(value) &&
    value.version === 1 &&
    (value.defaultName === null || typeof value.defaultName === "string") &&
    Array.isArray(value.checkouts) &&
    value.checkouts.every(isCheckout)
  );
}

const isCheckout = (value: unknown): value is Checkout =>
  isObject(value) &&
  typeof value.name === "string" &&
  value.name !== "" &&
  toLabel(value.name) === value.name &&
  typeof value.dir === "string" &&
  isAbsolute(value.dir) &&
  Array.isArray(value.ports) &&
  value.ports.length > 0 &&
  value.ports.every(isMapping) &&
  (value.run === null ||
    (isObject(value.run) &&
      Number.isInteger(value.run.pid) &&
      (value.run.pid as number) > 0 &&
      typeof value.run.startedAt === "number"));

/**
 * What these say is only a convenience, so a strange one is left out rather than
 * making the whole registry unreadable.
 */
function dropNonsense(checkout: Checkout): void {
  const { mainDir, setup, worktreeScript, chosenPort, lastRun, run, keepOn, autostart } = checkout;
  const { registeredAt, installInWorktrees, cleanUp, installed } = checkout;
  if (registeredAt !== undefined && !isTime(registeredAt)) delete checkout.registeredAt;
  if (mainDir !== undefined && !isFolder(mainDir)) delete checkout.mainDir;
  if (setup !== undefined && !isSetup(setup)) delete checkout.setup;
  if (worktreeScript !== undefined && !isScriptName(worktreeScript)) {
    delete checkout.worktreeScript;
  }
  if (chosenPort !== undefined && !isPublicPort(chosenPort)) delete checkout.chosenPort;
  if (lastRun !== undefined && !isLastRun(lastRun)) delete checkout.lastRun;
  if (keepOn !== undefined && keepOn !== true) delete checkout.keepOn;
  if (autostart !== undefined && autostart !== true) delete checkout.autostart;
  const { restart } = checkout;
  if (restart !== undefined && !(isRestart(restart) && isStart(restart.start))) {
    delete checkout.restart;
  }
  if (installInWorktrees !== undefined && installInWorktrees !== true) {
    delete checkout.installInWorktrees;
  }
  if (cleanUp !== undefined && cleanUp !== true) delete checkout.cleanUp;
  if (installed !== undefined && !isInstalled(installed)) delete checkout.installed;
  if (run === null) return;
  if (run.install !== undefined && !isRunInstall(run.install)) delete run.install;
  if (run.start !== undefined && !isStart(run.start)) delete run.start;
  if (run.background !== undefined && typeof run.background !== "boolean") delete run.background;
  if (run.extras !== undefined && !isListOf(isExtraRun)(run.extras)) delete run.extras;
  if (run.stop !== undefined && !["one", "all", "idle"].includes(run.stop)) delete run.stop;
  if (run.usedAt !== undefined && !isTime(run.usedAt)) delete run.usedAt;
  if (run.canRestart !== undefined && run.canRestart !== true) delete run.canRestart;
  if (run.restart !== undefined && typeof run.restart !== "string") delete run.restart;
  const { elsewhere } = run;
  if (elsewhere !== undefined && !(Array.isArray(elsewhere) && elsewhere.every(isPublicPort))) {
    delete run.elsewhere;
  }
}

const isChoice = (value: unknown): value is PlainLocalhost =>
  isObject(value) && isPort(value.port) && typeof value.name === "string";

const isLastRun = (value: unknown): boolean =>
  isStart(value) &&
  Number.isFinite(value.startedAt) &&
  (value.endedAt === undefined || Number.isFinite(value.endedAt)) &&
  typeof value.background === "boolean" &&
  typeof value.failed === "boolean" &&
  (value.resume === undefined || typeof value.resume === "boolean") &&
  (value.idle === undefined || typeof value.idle === "boolean") &&
  (value.idleHours === undefined || isHours(value.idleHours));

const isRunInstall = (value: unknown): value is RunInstall =>
  isObject(value) &&
  isCommand(value.command) &&
  isFolder(value.dir) &&
  isTime(value.startedAt) &&
  (value.endedAt === undefined || isTime(value.endedAt)) &&
  isStart(value.next) &&
  (value.waits === undefined || value.waits === true);

const isInstalled = (value: unknown): value is Installed =>
  isObject(value) &&
  isFolder(value.dir) &&
  isTime(value.at) &&
  (value.lockfile === undefined || isName(value.lockfile)) &&
  (value.folder === undefined ||
    (isObject(value.folder) &&
      typeof value.folder.id === "string" &&
      Number.isFinite(value.folder.changedAt)));

const isSetup = (value: unknown): boolean =>
  isObject(value) &&
  (value.start === undefined || isStart(value.start)) &&
  isListOf(isExtra)(value.extras);

const isStart = (value: unknown): value is Record<string, unknown> =>
  isObject(value) &&
  isCommand(value.command) &&
  isFolder(value.cwd) &&
  (value.extras === undefined || isListOf(isExtra)(value.extras));

/** Entries that are told apart by their name. */
const isListOf =
  (isEntry: (value: Record<string, unknown>) => boolean) =>
  (value: unknown): boolean =>
    Array.isArray(value) &&
    value.every((entry) => isObject(entry) && isName(entry.name) && isEntry(entry)) &&
    new Set(value.map(({ name }) => name)).size === value.length;

const isExtra = ({ command }: Record<string, unknown>): boolean => isCommand(command);

const isExtraRun = ({ state }: Record<string, unknown>): boolean =>
  ["running", "ended", "failed"].includes(state as string);

const isTime = (value: unknown): value is number => Number.isFinite(value) && Number(value) > 0;

/** 0: never. */
const isHours = (value: unknown): boolean => Number.isFinite(value) && Number(value) >= 0;

const isName = (value: unknown): boolean => typeof value === "string" && value !== "";

/** A name like "--help" would be an option to the package manager. */
export const isScriptName = (value: unknown): value is string =>
  typeof value === "string" && /^[^-\0][^\0]*$/.test(value);

/** A program name that is empty, or a zero byte anywhere, can't be started. */
const isCommand = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every((part) => typeof part === "string" && !part.includes("\0")) &&
  Boolean(value[0]);

const isFolder = (value: unknown): boolean =>
  typeof value === "string" && isAbsolute(value) && !value.includes("\0");

const isMapping = (value: unknown): value is PortMapping =>
  isObject(value) &&
  typeof value.app === "string" &&
  isPort(value.publicPort) &&
  isPort(value.privatePort) &&
  isPrivatePort(value.privatePort);

/** Reads, edits and writes the registry while no other process can. */
async function change<T>(edit: (state: RegistryState) => T | Promise<T>): Promise<T> {
  await mkdir(home(), { recursive: true, mode: 0o700 });
  if ((await stat(home())).mode & 0o077) await chmod(home(), 0o700);
  const lock = await takeLock(`${registryFile()}.lock`, LOCK_TIMEOUT_MS, lockedFor);
  try {
    const state = await readState();
    const before = JSON.stringify(state);
    const result = await edit(state);
    tidyPlain(state);
    if (JSON.stringify(state) !== before) await writeState(state);
    return result;
  } finally {
    await lock.close();
  }
}

/** The fixed temp name is safe under the lock, and a crashed writer's leftover is reused. */
async function writeState(state: RegistryState): Promise<void> {
  const temp = `${registryFile()}.tmp`;
  const file = await open(temp, "w", 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(`${JSON.stringify(state, null, 2)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, registryFile());
}

/** From macOS' <fcntl.h>: lock the file while opening it. Node passes it on but doesn't name it. */
const O_EXLOCK = 0x20;
const LOCK_TIMEOUT_MS = 10_000;
const lockedFor = (file: string): string =>
  `Another Portmates process has been changing the registry for ${LOCK_TIMEOUT_MS / 1000} seconds. ` +
  `Find it with \`lsof ${file}\`, stop it, and try again.`;

/**
 * The kernel holds the lock for as long as the file is open, and lets go when
 * the process ends, however it ends. So the lock file stays in place, and there
 * is no stale lock to recognise or break.
 */
export async function takeLock(
  file: string,
  patience: number,
  whenLocked: (file: string) => string,
): Promise<FileHandle> {
  if (process.platform !== "darwin") {
    throw new PortmatesError("Portmates only works on macOS for now.");
  }
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK;
  const deadline = performance.now() + patience;
  for (;;) {
    try {
      return await open(file, flags, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
    if (performance.now() > deadline) {
      throw new PortmatesError(whenLocked(file));
    }
    await sleep(5 + Math.random() * 20);
  }
}
