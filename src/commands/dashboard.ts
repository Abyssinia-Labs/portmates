import { basename, join } from "node:path";
import type { ReadStream, WriteStream } from "node:tty";
import { isDeepStrictEqual } from "node:util";
import { exists } from "../config.ts";
import type { InstallAnswer } from "../dashboard/install.ts";
import type { SavedChoice } from "../dashboard/setup.ts";
import { type DashboardStatus, isRunning as isUp, type PortAction } from "../dashboard/state.ts";
import { CommandFirst, InstallFirst } from "../dashboard.ts";
import { findPackagePlace } from "../dependencies.ts";
import { watchFinished } from "../finished.ts";
import { byHandThere, findInstall } from "../install.ts";
import type { Status as ProxyStatus } from "../proxy/lock.ts";
import { startOf, wantsResume } from "../registry.ts";
import { findStartAgain, lookForStart, readProjects, readScripts, watchStatus } from "../status.ts";
import {
  type Checkout,
  PortmatesError,
  type Program,
  type ProjectStatus,
  type StartCommand,
  type Status,
} from "../types.ts";
import type { Look } from "../worktree-folder.ts";
import { dontStartAtLogin, startAtLogin } from "./autostart.ts";
import { asTyped, type Context, errorText, findByName, printable } from "./context.ts";
import { forgetAndDelete, lookAtEach, sayOutcome, shortNames } from "./delete-folders.ts";
import { forgetIfFinished, forgetNow, isGone } from "./forget.ts";
import { restartProject } from "./restart.ts";
import { choose } from "./setup.ts";
import { findRefusal, refuseWithoutDependencies, startWithProxy } from "./start.ts";
import { sendLocalhost } from "./use.ts";

/**
 * Opens the dashboard. It owns the screen while it is open, so nothing given to
 * it may print: results show in the dashboard itself, and failures are thrown.
 */
export function dashboard(
  context: Context,
  terminal: { input: ReadStream; output: WriteStream },
): Promise<number> {
  const { registry, isRunning, isOurProxy, findListeners, findProgram, parents } = context;
  const status = watchStatus(
    { registry, isRunning, isOurProxy, findListeners, findProgram, parents },
    () => context.proxyPorts(),
  );
  /** What was remembered may be wrong once this ended, however it ended. */
  const changing = async <Result>(change: Promise<Result>): Promise<Result> => {
    try {
      return await change;
    } finally {
      status.forget();
    }
  };
  const login = watchLogin(context);
  const work = watchFinished();
  const code = context.runDashboard({
    ...terminal,
    homeDir: context.homeDir,
    color: context.color,
    readStatus: explained(async () => {
      const read = await login.addTo(withUnused(await status.read(), context.proxyStatus()));
      return { ...read, finished: work.of(read.projects) };
    }),
    openWindow: explained((checkout) => context.openWindow(checkout)),
    startProject: explained((...what) => changing(startProject(context, ...what))),
    restartProject: explained((checkout) => changing(restartOne(context, checkout))),
    readOutput: explained(({ name }) => context.readOutput(name)),
    stopProject: explained((checkout) => changing(context.stopProject(checkout, "one"))),
    stopProgram: explained(async (program, port) => {
      await changing(context.stopProgram(program, port));
      await restoreProxy(context, port);
    }),
    moveProject: explained((...what) => changing(moveProject(context, ...what))),
    setKeepOn: explained(({ name }, keepOn) => registry.setKeepOn(name, keepOn)),
    setAutostart: explained(async (checkout, autostart) => {
      try {
        if (autostart) return (await startAtLogin(context, checkout)).problems;
        await dontStartAtLogin(context, checkout.name);
        return [];
      } finally {
        login.forget();
      }
    }),
    setPort: explained((change) => changing(setPort(context, change))),
    setDefault: explained((name, ports) => sendLocalhost(context, name, ports)),
    forget: explained(({ name }) => changing(forgetNow(context, name))),
    readScripts: explained(({ dir }) => readScripts(dir)),
    readInstall: explained(async ({ dir }) => (await findPackagePlace(dir))?.install ?? null),
    saveSetup: explained((checkout, choice) => saveSetup(context, checkout, choice)),
    resume: explained((checkouts) => changing(resume(context, checkouts))),
    stopAll: explained((checkouts) =>
      changing(eachOf(checkouts, "stopped", (checkout) => context.stopProject(checkout, "all"))),
    ),
    clear: explained((checkouts, finished) => {
      // One after the other, as `portmates forget --gone` does it.
      let before: Promise<unknown> = Promise.resolve();
      const inTurn = (checkout: Checkout) => {
        const forgetIt = finished.includes(checkout) ? forgetIfFinished : forgetIfGone;
        const forgotten = before.then(() => forgetIt(context, checkout));
        // One that was kept may have changed, so it isn't offered again until that is known.
        forgotten.catch(() => work.drop(checkout.name));
        before = forgotten.catch(() => {});
        return forgotten;
      };
      return changing(eachOf(checkouts, "forgotten", inTurn));
    }),
    lookAtFolders: async (checkouts, signal) =>
      (await lookAtEach(context, checkouts, signal)).map(({ look }) => look),
    clearWithFolders: explained(({ checkouts, finished, looks = [] }) =>
      changing(clearWithFolders(context, checkouts, finished, looks, work.drop)),
    ),
  });
  // What git is still asked about would keep this from ending.
  return code.finally(work.close);
}

/** Adds since when nobody uses a project, which only the proxy knows: it is what stops them. */
function withUnused(status: Status, proxy: ProxyStatus | null): Status {
  // One from before this was there never stops anything.
  if (proxy && proxy.version === undefined) return { ...status, idleHours: 0 };
  const projects = status.projects.map((project) => {
    const { name, run } = project.checkout;
    const since = proxy?.unused?.[name];
    // It can still be about an earlier run.
    return run && typeof since === "number" && since >= run.startedAt
      ? { ...project, unusedSince: since }
      : project;
  });
  return { ...status, projects };
}

/** How long an answer about starting at login counts while nothing else changes. */
const LOGIN_ANSWER_MS = 60_000;

/**
 * Adds what only matters to somebody who has projects start at login. Finding that out starts
 * a program or looks into folders, so it isn't done anew for each read.
 */
function watchLogin(context: Context) {
  const { registry, isRunning, loginItem } = context;
  const isOff = remembered(async (marked: string[]) =>
    // The only place that says so is what `doctor` tells about it.
    (await loginItem.problems(marked)).some((text) => /\bis turned off\b/.test(text)),
  );
  // The status leaves these out while anything runs, and what starts at login always does.
  const toResume = remembered(async () => (await readProjects({ registry, isRunning })).resume);
  return {
    forget() {
      isOff.forget();
      toResume.forget();
    },
    async addTo(status: Status): Promise<DashboardStatus> {
      const some = (which: (project: ProjectStatus) => boolean | undefined) =>
        status.projects.filter(which).map(({ checkout }) => checkout.name);
      const marked = some(({ checkout }) => checkout.autostart);
      if (marked.length === 0) return status;
      const running = some(isUp);
      const waiting = some((project) => !isUp(project) && wantsResume(project.checkout));
      const isOnlyLogin = running.length > 0 && running.every((name) => marked.includes(name));
      const [off, resume] = await Promise.all([
        isOff.ask(marked, marked),
        isOnlyLogin && waiting.length > 0 ? toResume.ask([running, waiting]) : null,
      ]);
      return { ...status, ...(resume && { resume }), ...(off && { loginItemOff: true }) };
    },
  };
}

/** Asks again when `about` is different, or after a while. Null when it can't be found out. */
function remembered<Args extends unknown[], Answer>(find: (...args: Args) => Promise<Answer>) {
  let known: { about: unknown; until: number; answer: Promise<Answer | null> } | null = null;
  return {
    forget() {
      known = null;
    },
    ask(about: unknown, ...args: Args): Promise<Answer | null> {
      const now = performance.now();
      if (!known || now > known.until || !isDeepStrictEqual(known.about, about)) {
        // The rest of the dashboard is worth more than this, so a failure isn't passed on.
        const answer = find(...args).catch(() => null);
        known = { about, until: now + LOGIN_ANSWER_MS, answer };
      }
      return known.answer;
    },
  };
}

/** Does it for all of them at once. Those for which it fails don't stop the others. */
async function eachOf(
  checkouts: Checkout[],
  done: string,
  act: (checkout: Checkout) => Promise<void>,
): Promise<void> {
  const reasons = await Promise.all(
    checkouts.map(async (checkout) => {
      try {
        await act(checkout);
        return [];
      } catch (error) {
        // Not every message has the project's name.
        const reason = errorText(error);
        return [reason.includes(checkout.name) ? reason : `${checkout.name}: ${reason}`];
      }
    }),
  );
  const failed = reasons.flat();
  if (failed.length === 0) return;
  const { length } = checkouts;
  const counted =
    length === 1 ? [] : [`${length - failed.length} of ${length} projects were ${done}.`];
  throw new PortmatesError([...counted, ...failed].join("\n"));
}

/** Starts them as `portmates resume` does, and the proxy once. */
async function resume(context: Context, checkouts: Checkout[]): Promise<void> {
  const proxy = context.ensureProxy().then(() => null, errorText);
  await eachOf(checkouts, "started", async (checkout) => {
    const { checkouts } = await context.registry.read();
    const now = findByName({ checkouts }, checkout.name);
    const { lastRun } = now;
    if (!lastRun || !isDeepStrictEqual(lastRun, checkout.lastRun)) {
      throw new PortmatesError(
        `${checkout.name} changed in the meantime, so it was not started. ` +
          "Start it on its own if you still want it.",
      );
    }
    const start = await findStartAgain(now, checkouts);
    await refuseWithoutDependencies(checkout, checkouts);
    await context.startInBackground(checkout, startOf(start ?? lastRun), undefined, LEAVE);
  });
  const proxyFailure = await proxy;
  if (proxyFailure === null) return;
  throw new PortmatesError(
    "The projects were started, but Portmates' proxy could not be, so only their project " +
      `windows work: ${proxyFailure}`,
  );
}

/** The disk that has the folder may have been connected while the question was open. */
async function forgetIfGone(context: Context, checkout: Checkout): Promise<void> {
  if (!(await isGone(checkout))) {
    throw new PortmatesError(`${checkout.name} was kept, because its folder is there again.`);
  }
  await forgetNow(context, checkout.name);
}

/** Forgets them, and deletes the folders that can go. What didn't work comes with the rest. */
async function clearWithFolders(
  context: Context,
  checkouts: Checkout[],
  finished: Checkout[],
  looks: Look[],
  drop: (name: string) => void,
): Promise<string[]> {
  const { checkouts: known } = await context.registry.read();
  const chosen = finished.flatMap((checkout, i) => {
    const look = looks[i];
    return look ? [{ checkout, look }] : [];
  });
  const outcome = await forgetAndDelete(context, chosen);
  // One that was kept may have changed, so it isn't offered again until that is known.
  for (const { name } of outcome.left) drop(name);
  const said = sayOutcome(outcome, "name", shortNames(finished, known));
  const problems = [...outcome.kept, ...outcome.failed];
  const gone = checkouts.filter((checkout) => !finished.includes(checkout));
  let forgotten = 0;
  for (const checkout of gone) {
    try {
      await forgetIfGone(context, checkout);
      forgotten += 1;
    } catch (error) {
      problems.push(errorText(error));
    }
  }
  if (forgotten > 0) {
    const whose = forgotten === 1 ? "project whose folder was" : "projects whose folders were";
    said.push(`Forgot ${forgotten} ${whose} gone.`);
  }
  if (problems.length > 0) throw new PortmatesError([...said, ...problems].join("\n"));
  return said;
}

/** Saves what the screen showed, unless that isn't so any more. */
async function saveSetup(
  { registry }: Context,
  { name, dir, setup, worktreeScript, installInWorktrees }: Checkout,
  { start, extras, worktrees, installs, scripts }: SavedChoice,
): Promise<void> {
  const [now, state] = await Promise.all([readScripts(dir), registry.read()]);
  const checkout = findByName(state, name);
  const isSame =
    isDeepStrictEqual(checkout.setup, setup) &&
    checkout.worktreeScript === worktreeScript &&
    checkout.installInWorktrees === installInWorktrees;
  if (checkout.dir !== dir || !isSame) {
    throw new PortmatesError(`${name} changed in the meantime, so nothing was saved.`);
  }
  // One that was chosen for the worktrees before may be missing in this checkout by now.
  const forWorktrees = (worktrees ?? null) === (worktreeScript ?? null) ? undefined : worktrees;
  const names = [start, forWorktrees, ...extras];
  const chosen = (from: typeof now) => from.filter(({ name }) => names.includes(name));
  if (!isDeepStrictEqual(chosen(now), chosen(scripts))) {
    throw new PortmatesError(
      `The scripts of ${name} changed in the meantime, so nothing was saved. ` +
        "Open its setup again to see them.",
    );
  }
  const isNothing = start === undefined && extras.length === 0;
  await registry.setSetup(name, isNothing ? { extras: [] } : choose(dir, now, start, extras));
  if (forWorktrees !== undefined) await registry.setWorktreeScript(name, forWorktrees);
  if (installs !== undefined && installs !== (installInWorktrees === true)) {
    await registry.setInstallInWorktrees(name, installs);
  }
}

/** The list shows how an install goes, so nothing here waits for its end. */
const LEAVE = { leavesInstall: true };

async function startProject(
  context: Context,
  checkout: Checkout,
  start: StartCommand,
  install?: InstallAnswer,
): Promise<void> {
  if (install === undefined) await refuse(context, checkout, "started");
  if (install === "always") {
    const { registry } = context;
    const main = (await findInstall(checkout, (await registry.read()).checkouts))?.main;
    if (main) await registry.setInstallInWorktrees(main, true);
  }
  const wishes = { ...LEAVE, isAsked: install !== undefined };
  sayProxyFailure(checkout, await startWithProxy(context, checkout, start, wishes));
}

async function restartOne(context: Context, checkout: Checkout): Promise<void> {
  const { name, run } = checkout;
  if (run?.background) await refuse(context, checkout, "restarted");
  const done = await restartProject(context, name, LEAVE);
  if (!done) throw new PortmatesError(`${name} ended in the meantime, so it wasn’t restarted.`);
  sayProxyFailure(checkout, done.proxyFailure);
}

function sayProxyFailure({ name }: Checkout, reason: string | null): void {
  if (reason === null) return;
  throw new PortmatesError(
    `${name} was started, but Portmates' proxy could not be, so only its project ` +
      `window works: ${reason}`,
  );
}

/** Refuses what `portmates start` refuses too, in fewer words and with the command apart. */
async function refuse(
  context: Context,
  checkout: Checkout,
  done: "started" | "restarted" | "moved" | "changed",
): Promise<void> {
  const { checkouts } = await context.registry.read();
  const missing = await findRefusal(checkout, checkouts);
  if (!missing) return;
  if (missing.busy !== null) return refuseWithoutDependencies(checkout, checkouts);
  const { name, dir, mainDir } = checkout;
  const isUnfinished = missing.why === "unfinished";
  const isEmpty = await exists(join(missing.dir, "node_modules"));
  let effect = "it can’t run as it should";
  // Only from inside the main checkout does it find the packages there.
  if (!isUnfinished && mainDir !== undefined && missing.dir.startsWith(join(mainDir, "/"))) {
    if (await exists(join(mainDir, "node_modules"))) {
      const main = checkouts.find((other) => other.dir === mainDir)?.name ?? basename(mainDir);
      effect = `it would run with ${printable(main)}’s packages`;
    }
  }
  const where = missing.dir === dir ? "in its folder" : `in ${printable(missing.dir)}`;
  let why = isEmpty ? "its node_modules has no packages" : "it has no node_modules";
  if (isUnfinished) why = "its packages were only installed in part";
  const reason = `It was not ${done}: ${why}, so ${effect}.\nRun this ${where} first:`;
  const command = byHandThere(missing);
  if (done !== "started") throw new CommandFirst(name, reason, command);
  throw new InstallFirst(name, reason, command, {
    command: missing.command,
    dir: missing.dir === dir ? null : missing.dir,
    isUnfinished,
    main: missing.main,
  });
}

/** Stops what somebody started without Portmates, and starts the same project through it. */
async function moveProject(
  context: Context,
  program: Program,
  port: number,
  checkout: Checkout,
  start: StartCommand,
): Promise<void> {
  const { name } = checkout;
  // Whatever keeps it from being started has to come up before anything is stopped.
  await refuse(context, checkout, "moved");
  if (context.isRunning(findByName(await context.registry.read(), name))) {
    throw new PortmatesError(
      `${name} runs through Portmates by now, so nothing was stopped. Stop the other one with x.`,
    );
  }
  await context.stopProgram(program, port);
  let proxyFailure: string | null;
  try {
    proxyFailure = await startWithProxy(context, checkout, start, LEAVE);
  } catch (error) {
    // "{3000}" is only for Portmates to fill in.
    const command = start.command.map((part) => part.replace(/\{(\d+)\}/g, "$1"));
    throw new PortmatesError(
      `${name} was stopped, but it could not be started through Portmates, so it isn't running ` +
        `now. Select it and press enter to try again, or run it yourself: ` +
        `${asTyped(["cd", start.cwd])} && ${asTyped(command)}\n${errorText(error)}`,
    );
  }
  sayProxyFailure(checkout, proxyFailure);
}

/** Sets the port on which it answers, and starts it again so that it counts. */
async function setPort(
  context: Context,
  { checkout, port, owner, isSet }: PortAction,
): Promise<void> {
  const { registry } = context;
  const { name, run } = checkout;
  // Whatever keeps it from being started has to come up before anything is changed.
  if (run?.background) await refuse(context, checkout, "changed");
  if (!isSet) await registry.setPort(owner, port);
  if (!run?.background) return;

  const set = `${owner} is set to port ${port}`;
  const state = await registry.read();
  const known = await lookForStart(findByName(state, name), state.checkouts);
  // As it runs now, since that is what turned out to answer there.
  const start = run.start ?? (known.start?.guessed === false ? known.start : undefined);
  if (!start) {
    throw new PortmatesError(
      `${set}, but Portmates doesn't know how to start ${name} again. Stop it with x, and start it ` +
        `once with: portmates start ${name} -- <command>`,
    );
  }
  try {
    await context.stopProject(checkout, "one");
  } catch (error) {
    throw new PortmatesError(`${set}, but it still runs as before: ${errorText(error)}`);
  }
  let proxyFailure: string | null;
  try {
    const again = withPort(start, checkout, port);
    proxyFailure = await startWithProxy(context, checkout, again, LEAVE);
  } catch (error) {
    throw new PortmatesError(
      `${set}, but ${name} could not be started again, so it isn't running now. ` +
        `Select it and press enter to try again.\n${errorText(error)}`,
    );
  }
  sayProxyFailure(checkout, proxyFailure);
}

/** The command with the new port in the braces that had the old one. */
function withPort(start: StartCommand, { ports }: Checkout, port: number): StartCommand {
  const old = ports[0]?.publicPort;
  const command = start.command.map((part) => part.replaceAll(`{${old}}`, `{${port}}`));
  return { ...startOf(start), command };
}

/** After a program was stopped, so that the port goes to the running projects. */
async function restoreProxy(context: Context, port: number): Promise<void> {
  try {
    const { checkouts } = await context.registry.read();
    if (checkouts.some((checkout) => context.isRunning(checkout))) await context.ensureProxy();
  } catch (error) {
    throw new PortmatesError(
      `The program was stopped and port ${port} is free, but Portmates' proxy could not be ` +
        `started again: ${errorText(error)}`,
    );
  }
}

/** The dashboard shows a PortmatesError's message, so every failure becomes one. */
function explained<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await action(...args);
    } catch (error) {
      if (error instanceof PortmatesError) throw error;
      throw new PortmatesError(errorText(error), { cause: error });
    }
  };
}
