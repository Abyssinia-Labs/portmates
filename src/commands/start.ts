import { setTimeout as sleep } from "node:timers/promises";
import type { StartWishes } from "../background.ts";
import { exists, findProject, portsOf } from "../config.ts";
import { missingDependencies } from "../dependencies.ts";
import { explainElsewhere, explainStrangePorts, strangePorts } from "../elsewhere.ts";
import {
  beginsInstall,
  endsInstall,
  failedInstall,
  findInstall,
  installByHand,
  type NeededInstall,
  offerInstall,
} from "../install.ts";
import { isInstalling, startOf } from "../registry.ts";
import { isBetween } from "../restart.ts";
import {
  type FoundStart,
  findOutside,
  findStart,
  lookForStart,
  type Start,
  silentApps,
} from "../status.ts";
import { type Checkout, PortmatesError, type StartCommand } from "../types.ts";
import {
  asTyped,
  type Context,
  errorText,
  findByName,
  joined,
  lastLines,
  printable,
  proxyWarning,
  withExtras,
} from "./context.ts";
import { sayWhere } from "./reach.ts";

/** How often to look whether a project answers. */
const LOOK_EVERY_MS = 100;

export interface StartOptions {
  /** How many seconds it may take to answer, or null not to wait. */
  wait: number | null;
  /** What to start this time, or null for what Portmates knows. */
  command: string[] | null;
  /** It was asked to restart, but doesn't run. */
  isRestart?: true;
}

export async function start(
  context: Context,
  name: string | undefined,
  { wait, command, isRestart }: StartOptions,
): Promise<number> {
  const { registry, out, err } = context;
  const known = await findKnown(context, name);
  if (known && isBetween(known)) {
    out(
      `${known.name} is restarting` +
        (command ? ", so the command you gave was not used." : ", so there is nothing to start."),
    );
    if (wait !== null) await untilReady(context, known.name, wait);
    return 0;
  }
  if (known && context.isRunning(known)) {
    const outside = lookOutside(context, known);
    out(
      command
        ? `${known.name} is already running, so the command you gave was not used. ` +
            `To use it, run \`portmates stop ${known.name}\` first.`
        : isInstalling(known)
          ? `${known.name} is already starting, and installs its packages first.`
          : `${known.name} is already running.`,
    );
    for (const message of await outside) err(message);
    if (wait !== null) await untilReady(context, known.name, wait);
    return 0;
  }
  // Looked up before a new folder is registered, so that one without a command never is.
  const project = known ?? (await findProject(context.cwd));
  const { dir } = project;
  const { checkouts } = await registry.read();
  const given =
    command &&
    startOf({
      command,
      cwd: name === undefined ? context.cwd : dir,
      extras: known?.setup?.extras ?? [],
    });
  const { usual, obstacle } = await planStart(known ?? { dir }, checkouts, given);
  if (obstacle?.kind === "gone") {
    throw new PortmatesError(
      `${known?.name ?? "This project"} can't be started, because its folder is gone: ` +
        printable(dir),
    );
  }
  const found = given ?? usual;
  const next = given ? await lookForStart(known ?? { dir }, checkouts) : {};
  if (!found || obstacle?.kind === "unknown") {
    const port = obstacle?.kind === "unknown" ? obstacle.port : 3000;
    const words = name === undefined ? "start" : `start ${known?.name}`;
    throw new PortmatesError(
      `Portmates doesn't know how to start ${known?.name ?? "this project"}: no earlier run is ` +
        "known, and its folder has no package.json with a dev or start script. " +
        `Give it the command once: portmates ${words} -- <command>\n` +
        "If its server isn't a Node program, write its usual port in braces where the command " +
        `takes it, for example: portmates ${words} -- wrangler dev --port {${port}}`,
    );
  }
  if (obstacle?.kind === "port") {
    throw new PortmatesError(`${known?.name ?? project.name} wasn't started. ${obstacle.why}`);
  }
  // Before a new folder is registered, too.
  await refuseWithoutDependencies(project, checkouts);
  const checkout = known ?? (await registry.ensure(context.cwd));
  const warning = await dependenciesWarning(checkout, checkouts);
  if (warning !== null) err(warning);

  if (!given && usual?.guessed) {
    const source = usual.from === "main" ? "how its main checkout is started" : "its package.json";
    out(
      `There is no earlier run of ${checkout.name} to repeat, so this is a guess from ` +
        `${source}: ${asTyped(usual.command)}`,
    );
  }
  // This takes a moment, so it doesn't hold up the start. What it finds can explain a failed one.
  const outside = lookOutside(context, checkout);
  let proxyFailure: string | null;
  try {
    proxyFailure = await startWithProxy(context, checkout, found, sayInstall(context));
  } finally {
    for (const message of await outside) err(message);
  }
  const place = found.cwd === checkout.dir ? "" : `, in ${printable(found.cwd)}`;
  out(
    `${isRestart ? `${checkout.name} wasn't running, so it was only started,` : `Started ${checkout.name} in the background`} ` +
      `with: ${withExtras(found)}${place}\n` +
      `See what it prints with \`portmates output ${checkout.name}\`, ` +
      `and stop it with \`portmates stop ${checkout.name}\`.`,
  );
  const note = given ? sayNext(checkout, given, next) : sayReplaced(checkout, usual);
  if (note !== null) out(note);
  if (wait !== null) {
    await untilReady(context, checkout.name, wait, { background: true, proxyFailure });
  } else if (proxyFailure !== null) err(proxyWarning(checkout, proxyFailure));
  return 0;
}

/** That the next start without a command won't repeat this one, or null when it will. */
function sayNext(
  { name }: Checkout,
  given: StartCommand,
  { start, worktreeChoice }: FoundStart,
): string | null {
  if (worktreeChoice?.isMissing) {
    const { main, script } = worktreeChoice;
    return (
      `Without a command, \`portmates start ${name}\` still starts nothing: the worktrees of ` +
      `${main} start with ${printable(script)}, and this one doesn't have that script. ` +
      `To choose one for it: portmates setup ${name} --start <script>`
    );
  }
  const isChosen = start?.from === "setup" || start?.from === "worktrees";
  if (!isChosen || asTyped(start.command) === asTyped(given.command)) return null;
  return (
    `Without a command, \`portmates start ${name}\` still uses the one chosen in ` +
    `\`portmates setup\`: ${asTyped(start.command)}`
  );
}

/** That a choice for worktrees took the place of what ran last, or null when it didn't. */
export function sayReplaced(
  { name, lastRun }: Checkout,
  start: (StartCommand & Pick<Partial<Start>, "from">) | null,
): string | null {
  if (start?.from !== "worktrees" || !lastRun) return null;
  const before = asTyped(lastRun.command);
  if (before === asTyped(start.command)) return null;
  return (
    `${name} was started last with: ${before}\nWhat was chosen for its main checkout's worktrees ` +
    "in `portmates setup` counts before that."
  );
}

/** What keeps a project from being started, whoever asks for it. */
export type Obstacle =
  | { kind: "gone" }
  /** Nothing says how it is started. `port`: its main one. */
  | { kind: "unknown"; port: number }
  /** Its command has a port in braces that isn't the project's. */
  | { kind: "port"; why: string };

/**
 * How a project would be started now, and what is in the way of that. Changes nothing. `given`
 * is a command to use instead of the `usual` one, which is null then. Missing dependencies are
 * looked for apart. Throws when a worktree lacks the script that was chosen for it.
 */
export async function planStart(
  project: Pick<Checkout, "dir" | "setup" | "lastRun">,
  checkouts: Checkout[],
  given: StartCommand | null = null,
): Promise<{ usual: Awaited<ReturnType<typeof findStart>>; obstacle: Obstacle | null }> {
  const { dir } = project;
  if (!(await exists(dir))) return { usual: null, obstacle: { kind: "gone" } };
  // With a command to use, it doesn't matter that a worktree lacks the script chosen for it.
  const usual = given ? null : await findStart(project, checkouts);
  const found = given ?? usual;
  // Not what the registry has: that is only brought up to date by the run itself.
  const { apps } = portsOf(await findProject(dir), checkouts);
  if (!found) {
    return { usual, obstacle: { kind: "unknown", port: apps[0]?.publicPort ?? 3000 } };
  }
  // The program would get the braces themselves, so it can't come up where it is expected.
  const strange = strangePorts(found.command, apps);
  if (strange.length === 0) return { usual, obstacle: null };
  const why = await explainStrangePorts(dir, found.command, apps, strange, checkouts);
  return { usual, obstacle: { kind: "port", why } };
}

type Named = Pick<Checkout, "name" | "dir">;

/** Says that packages are installed, and stops that on Ctrl-C. `isAlone`: nothing else starts. */
export const sayInstall = ({ out }: Pick<Context, "out">, isAlone = true): StartWishes => ({
  endsWithCtrlC: true,
  onInstall: (name, { command, startedAt, endedAt }) => {
    if (endedAt === undefined) out(beginsInstall(name, command));
    else if (isAlone) out(endsInstall(endedAt - startedAt));
  },
});

/**
 * What to say when a project's dependencies aren't installed. Null when they are, and when
 * its run installs them.
 */
export async function dependenciesWarning(
  { name, dir }: Named,
  checkouts: Checkout[],
): Promise<string | null> {
  const needed = await findInstall({ dir }, checkouts);
  if (needed) {
    if (needed.isChosen) return null;
    const effect =
      needed.why === "unfinished"
        ? "were only installed in part, so it may not work"
        : "aren't installed, so it can silently use the main checkout's, which may be other versions";
    return `The dependencies of ${name} ${effect}. Install them with:\n${installByHand(needed)}`;
  }
  const missing = await missingDependencies({ dir });
  if (!missing) return null;
  return (
    `The dependencies of ${name} aren't installed, so it may not work. Install them with:\n` +
    `${asTyped(["cd", missing.dir])} && ${asTyped(missing.install)}`
  );
}

/**
 * What keeps a worktree from being started: its dependencies aren't installed, and nobody
 * chose that Portmates does that. Null when nothing does. Elsewhere the project fails by itself.
 */
export async function findRefusal(
  { dir }: Pick<Named, "dir">,
  checkouts: Checkout[],
): Promise<NeededInstall | null> {
  const needed = await findInstall({ dir }, checkouts);
  return needed?.isChosen === false ? needed : null;
}

/** Refuses to start a worktree without its dependencies. */
export async function refuseWithoutDependencies(
  { name, dir }: Named,
  checkouts: Checkout[],
): Promise<void> {
  const needed = await findRefusal({ dir }, checkouts);
  if (!needed) return;
  if (needed.busy !== null) {
    throw new PortmatesError(
      `${name} wasn't started, because its dependencies are being installed now, for ` +
        `${needed.busy}. Start it again after that.`,
    );
  }
  const why =
    needed.why === "unfinished"
      ? "because its dependencies were only installed in part: Portmates was stopped before " +
        "the end, or it failed. What is there has to go first. "
      : "because its dependencies aren't installed. A worktree needs its own: without them it " +
        "can silently use the main checkout's, which may be other versions. ";
  throw new PortmatesError(
    `${name} wasn't started, ${why}Install them, then start it again:\n` +
      `${installByHand(needed)}\n${offerInstall(needed.main)}`,
  );
}

/** What to say about programs in the project's folder that Portmates didn't start. */
async function lookOutside(context: Context, { name, dir, ports }: Checkout): Promise<string[]> {
  const now = Date.now();
  try {
    const running = (await context.registry.read()).checkouts.filter(context.isRunning);
    const publicPorts = ports.map(({ publicPort }) => publicPort);
    const found = await findOutside(dir, publicPorts, running, context);
    // Never what is only starting now. When a program began is known to the second.
    const earlier = found.filter(({ program }) => program.startedAt + 1000 <= now);
    return earlier.map(({ program: { command, pid }, ports }) => {
      const those = joined(ports.map(String));
      return (
        `${name} also runs outside Portmates: ${printable(command)} (process ${pid}), started ` +
        `in its folder, has port ${those}. So its address there may not work, or show that one ` +
        `instead. Stop it with: kill ${pid}`
      );
    });
  } catch {
    return []; // It is only a hint.
  }
}

/**
 * Waits until every app answers, and says where. Throws when it ended, took too long,
 * answers on another port than it should, or when its address doesn't lead to it.
 */
export async function untilReady(
  context: Context,
  name: string,
  seconds: number,
  about: {
    /** Whether it is known to be a run in the background. */
    background?: boolean;
    proxyFailure?: string | null;
    /** Other words for where it is, and for that it ended after it printed this. */
    ready?: (url: string) => string;
    ended?: (output: string) => string;
  } = {},
): Promise<void> {
  let { background = false } = about;
  let deadline = performance.now() + seconds * 1000;
  let isTold = false;
  let checkout: Checkout;
  for (;;) {
    // Each time anew: it may have ended, and a start can change its ports.
    const state = await context.registry.read();
    checkout = findByName(state, name);
    const isOld = isBetween(checkout);
    if (!isOld && !context.isRunning(checkout)) {
      // What is kept after a run in a terminal is from an earlier one.
      const output = background ? await context.readOutput(name) : "";
      const aboutInstall = background ? failedInstall(name, output) : null;
      if (aboutInstall !== null) throw new PortmatesError(aboutInstall);
      if (about.ended) throw new PortmatesError(about.ended(output));
      throw new PortmatesError(`${name} ended before it was ready.${quoted(lastLines(output))}`);
    }
    if (!isOld) background = checkout.run?.background === true;
    if (!isOld && checkout.run?.install && isInstalling(checkout)) {
      // Somebody else started it. The time that it may take counts from its own command.
      if (!isTold) context.out(beginsInstall(name, checkout.run.install.command));
      isTold = true;
      deadline = performance.now() + seconds * 1000;
      await sleep(LOOK_EVERY_MS);
      continue;
    }
    // What still answers then is about to be stopped.
    const silent = isOld ? checkout.ports : await silentApps(checkout);
    if (silent.length === 0) break;
    const elsewhere = isOld ? [] : (checkout.run?.elsewhere ?? []);
    if (elsewhere.length > 0) {
      throw new PortmatesError(
        `${await explainElsewhere(checkout, silent, elsewhere, state.checkouts)}\n` +
          `${name} was not stopped. With that in place, run \`portmates stop ${name}\` and ` +
          "start it again.",
      );
    }
    if (performance.now() > deadline) {
      const output = background ? quoted(lastLines(await context.readOutput(name))) : "";
      throw new PortmatesError(
        `${name} still doesn't answer on every port after ${seconds} seconds. ` +
          `It was not stopped.${output}`,
      );
    }
    await sleep(LOOK_EVERY_MS);
  }

  await sayWhere(context, checkout, about.proxyFailure ?? null, about.ready);
}

/** The end of what it printed, to go after a message. */
const quoted = (lines: string): string => lines && `\nThe last it printed:\n${lines}`;

/**
 * Starts a project, and the proxy beside it. Prints nothing. Throws when the
 * project didn't start; gives the reason when only the proxy didn't, or null.
 */
export async function startWithProxy(
  context: Context,
  checkout: Checkout,
  start: StartCommand,
  wishes?: StartWishes,
): Promise<string | null> {
  const proxy = context.ensureProxy().then(() => null, errorText);
  await context.startInBackground(checkout, startOf(start), undefined, wishes);
  return proxy;
}

/** The project with this name, or else the current folder's, if that one is registered. */
export async function findKnown(
  context: Context,
  name: string | undefined,
): Promise<Checkout | undefined> {
  const state = await context.registry.read();
  if (name !== undefined) return findByName(state, name);
  const { dir } = await findProject(context.cwd);
  return state.checkouts.find((checkout) => checkout.dir === dir);
}
