/**
 * Restarts, as the registry knows them (docs/architecture.md, "Restarting"). A project in the
 * background is stopped and started by whoever was asked. One in a terminal does it itself.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isAlive, isInstalling, isRunning } from "./registry.ts";
import { type Checkout, PortmatesError, type Registry, type Restart } from "./types.ts";

/** A restart that takes longer isn't shown as one any more, whatever became of it. */
export const RESTART_MS = 60_000;
/** Asks the `portmates run` in a terminal to restart. Only for one that says that it can. */
export const RESTART_SIGNAL = "SIGUSR2";
/** How long a run that is only starting may take to say with what. */
const START_MS = 5_000;
/** As long as `portmates stop` waits for the end, and a start in the background for the start. */
const STOP_MS = 15_000;
const AGAIN_MS = 20_000;
const LOOK_EVERY_MS = 25;

/** The new run is recorded, though it may have ended since. */
export const isBack = ({ run, restart }: Checkout): boolean =>
  run !== null && run.restart === restart?.id;

/**
 * Since when a project is restarting, or null. Until the new run is there, that takes the
 * process that does it. So a restart that was cut off is over at once.
 */
export function restartingSince(checkout: Checkout): number | null {
  const { restart } = checkout;
  if (!restart || restart.refused) return null;
  const age = Date.now() - restart.at;
  if (age < -1_000 || age >= RESTART_MS) return null;
  const { pid, at } = restart;
  const goesOn = isBack(checkout) || isRunning({ ...checkout, run: { pid, startedAt: at } });
  if (!goesOn || (isBack(checkout) && !isRunning(checkout))) return null;
  // It came back, and ended.
  if (checkout.run === null && (checkout.lastRun?.startedAt ?? 0) >= at) return null;
  return at;
}

/** Restarting, and the new run isn't there yet: the old one is about to end, or nothing runs. */
export const isBetween = (checkout: Checkout): boolean =>
  !isBack(checkout) && restartingSince(checkout) !== null;

/**
 * How a restart in the background came to nothing: it ended soon after, or never began, and
 * nobody stopped it. Null when it didn't. For one that isn't running.
 */
export function failedRestart(checkout: Checkout): Restart | null {
  const { restart, lastRun } = checkout;
  if (!restart?.background) return null;
  if (restart.refused) return restart;
  if (!lastRun || lastRun.startedAt < restart.at || lastRun.resume || lastRun.idle) return null;
  const { endedAt } = lastRun;
  return endedAt !== undefined && endedAt - restart.at < RESTART_MS ? restart : null;
}

/** For the registry, when the run that a restart led to is recorded. */
export function refuseEnded({ name, restart }: Checkout, id: string): void {
  if (restart?.id !== id) throw stoppedMeanwhile(name);
}

const stoppedMeanwhile = (name: string): PortmatesError =>
  new PortmatesError(
    `${name} was stopped while it was restarting, so it wasn't started again. ` +
      `Start it with: portmates start ${name}`,
  );

/** Apart from its `start`, which the registry looks at. */
export const isRestart = (value: unknown): value is Restart => {
  if (typeof value !== "object" || value === null) return false;
  const { id, pid, at, background, refused } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    Number.isInteger(pid) &&
    Number(pid) > 0 &&
    Number.isFinite(at) &&
    typeof background === "boolean" &&
    (refused === undefined || refused === true)
  );
};

/**
 * Notes that a project is about to restart, which only one can at a time. Null when it doesn't
 * run. Throws when it can't, and has changed nothing then.
 */
export async function beginRestart(registry: Registry, name: string): Promise<Restart | null> {
  const deadline = performance.now() + START_MS;
  for (;;) {
    let made: Restart | null = null;
    let isStarting = false;
    await registry.setRestart(name, (checkout) => {
      const { run, restart = null } = checkout;
      if (isBetween(checkout)) throw new PortmatesError(`${name} is restarting already.`);
      if (!run || !isRunning(checkout)) return restart;
      if (run.stop) {
        throw new PortmatesError(
          `${name} is being stopped right now, so it wasn't restarted. ` +
            `Once it has ended, start it with: portmates start ${name}`,
        );
      }
      if (isInstalling(checkout)) {
        throw new PortmatesError(
          `${name} installs its packages and starts after that, so there is nothing to restart.`,
        );
      }
      if (!run.start) {
        isStarting = true;
        return restart;
      }
      const background = run.background === true;
      if (!background && !run.canRestart) throw tooOld(name);
      const pid = background ? process.pid : run.pid;
      made = { id: randomUUID(), pid, at: Date.now(), start: run.start, background };
      return made;
    });
    if (made || !isStarting) return made;
    if (performance.now() > deadline) {
      throw new PortmatesError(
        `${name} is only just starting, so it wasn't restarted. Try again once it is up.`,
      );
    }
    await delay(LOOK_EVERY_MS);
  }
}

const tooOld = (name: string): PortmatesError =>
  new PortmatesError(
    `${name} runs in a terminal, and was started there by an older version of Portmates, which ` +
      "can't start it again. Nothing was changed. Press Ctrl-C in that terminal and start it " +
      `there again. Or let it go on in the background: portmates stop ${name}, and then ` +
      `portmates start ${name}`,
  );

/** Notes that a restart is over, if it is still that one. */
export const endRestart = (registry: Registry, name: string, { id }: Restart): Promise<void> =>
  registry.setRestart(name, ({ restart }) => (restart && restart.id !== id ? restart : null));

/** Whether somebody has stopped the project since, or started it. */
export async function wasOvertaken(
  registry: Registry,
  name: string,
  { id }: Restart,
): Promise<boolean> {
  const { checkouts } = await registry.read();
  return checkouts.find((checkout) => checkout.name === name)?.restart?.id !== id;
}

/**
 * For a stop that a person asked for: the project doesn't come back. Gives it as it is then,
 * since the new run may be there already. Null when it isn't restarting.
 */
export async function cancelRestart(
  registry: Registry,
  name: string,
  how: "one" | "all",
): Promise<Checkout | null> {
  let found: Checkout | null = null;
  await registry.setRestart(name, (checkout) => {
    if (restartingSince(checkout) === null) return checkout.restart ?? null;
    found = checkout;
    // In this same step: its old run can end at any moment, and says then why it did.
    if (checkout.run && isRunning(checkout)) {
      if (checkout.run.stop !== "one") checkout.run.stop = how;
    }
    // Its old run ended for the restart. Now it is stopped, and only `stop --all` is resumed.
    else if (how === "one") delete checkout.lastRun?.resume;
    return null;
  });
  return found;
}

/**
 * Has the `portmates run` in a terminal start its project again. Resolves once its command has
 * started. Throws when it ended instead.
 */
export async function restartInTerminal(
  registry: Registry,
  name: string,
  { id, pid, at }: Restart,
): Promise<void> {
  process.kill(pid, RESTART_SIGNAL);
  let began = performance.now();
  for (;;) {
    // Before the look at the registry: it writes there how it ended, and then ends.
    const isUp = isAlive(pid);
    const { checkouts } = await registry.read();
    const checkout = checkouts.find((one) => one.name === name);
    const { run, restart, lastRun } = checkout ?? {};
    if (run?.restart === id && run.start) return;
    if (restart?.id !== id) throw stoppedMeanwhile(name);
    // That has a limit of its own.
    if (checkout && run?.restart === id && isInstalling(checkout)) began = performance.now();
    const hasRun = (lastRun?.startedAt ?? 0) >= at;
    if (hasRun || !isUp) {
      throw new PortmatesError(
        `${name} was ${hasRun ? "started again, but ended at once" : "stopped, but didn't start again"}. ` +
          `Its terminal says why. Start it there again, or in the background with: portmates start ${name}`,
      );
    }
    const isOld = run != null && run.restart !== id;
    if (performance.now() - began > (isOld ? STOP_MS : STOP_MS + AGAIN_MS)) {
      throw new PortmatesError(
        isOld
          ? `${name} (process ${pid}) hasn't ended after ${STOP_MS / 1000} seconds. It starts ` +
              "again once it has. To end it, press Ctrl-C in its terminal, up to three times."
          : `${name} was stopped, and hasn't started again yet. Look at its terminal.`,
      );
    }
    await delay(LOOK_EVERY_MS);
  }
}

/** For a run in a terminal that has ended to start again: the id that its next run needs. */
export async function nextRun(registry: Registry, name: string): Promise<string> {
  const { checkouts } = await registry.read();
  const restart = checkouts.find((checkout) => checkout.name === name)?.restart;
  if (restart?.pid !== process.pid) throw stoppedMeanwhile(name);
  return restart.id;
}

/**
 * Gives back a function that puts this terminal's settings as they are now. A dev server that
 * reads single keys can leave it so that Ctrl-C no longer works.
 */
export function rememberTerminal(): () => void {
  const read = () => stty("-g");
  const before = read();
  return () => {
    // Only when needed: a program that isn't in front would be held for changing it.
    if (before !== null && read() !== before) stty(before);
  };
}

function stty(setting: string): string | null {
  if (!process.stdin.isTTY) return null;
  try {
    return execFileSync("/bin/stty", [setting], {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "ignore"],
      timeout: 1_000,
    }).trim();
  } catch {
    return null; // The terminal is gone, for example.
  }
}
