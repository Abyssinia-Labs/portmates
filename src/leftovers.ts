/**
 * Ends what a run left behind that couldn't clean up itself, because `portmates run` was
 * killed or crashed. The registry still has the record of such a run.
 */
import { addToOutput } from "./background.ts";
import {
  gone,
  type Known,
  listProcesses,
  ownVariables,
  type ProcessInfo,
  portHolders,
  runIdOf,
  signalAll,
} from "./processes.ts";
import { isAlive, isRunning } from "./registry.ts";
import type { Checkout, Registry } from "./types.ts";

const TERM_MS = 2_000;
const GROUP = "PORTMATES_GROUP=";

/** What to tell people about it. Null when nothing was left, or nothing that is certain. */
export async function endLeftovers(registry: Registry, checkout: Checkout): Promise<string | null> {
  const ended = new Map<number, Known>();
  // Mostly the port is free after the first round. Finding out who holds it can take seconds.
  for (const isAboutPort of [false, true]) {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      // Looked up again before each signal, so that it can't hit a later process.
      const found = await findLeftovers(registry, checkout, ended, isAboutPort);
      if (found.length === 0) break;
      signalAll(found, signal);
      for (const one of found) ended.set(one.pid, one);
      await gone(
        found.map(({ pid }) => pid),
        TERM_MS,
      );
    }
  }
  if (ended.size === 0) return null;
  const programs = ended.size === 1 ? "a program" : `${ended.size} programs`;
  return (
    `The last run of ${checkout.name} was cut off and had left ${programs} running. ` +
    `Portmates has ended ${ended.size === 1 ? "it" : "them"}.`
  );
}

/**
 * Having the run's marker isn't enough. An editor that a project opened has it as well, and
 * so has all that a person starts in that editor's terminal. So this begins with programs
 * that lost their parent and are in the run's own process group, which daemons leave, or
 * on the project's private port. From there it goes down, as far as the marker does.
 */
async function findLeftovers(
  registry: Registry,
  { run, ports }: Checkout,
  known: Map<number, Known>,
  isAboutPort: boolean,
): Promise<ProcessInfo[]> {
  if (!run) return [];
  const marker = `PORTMATES_RUN=${runIdOf(run)}`;
  const onPort = isAboutPort ? await portHolders(ports, marker) : [];
  const holders = new Set(onPort.map(({ pid }) => pid));
  const all = await listProcesses();
  if (!isGone(run, all)) return [];

  const { checkouts } = await registry.read();
  const runs = new Map(checkouts.map(({ run }) => [run?.pid, run?.startedAt ?? 0]));
  const above = ancestors(all, process.pid);
  const candidates = all.filter(
    ({ pid, user, zombie, startedAt }) =>
      !zombie &&
      user === process.getuid?.() &&
      // Whoever asks for this can itself be below a leftover, in a terminal for example.
      !above.has(pid) &&
      // A project that was started from inside this one, in the same terminal.
      !(startedAt <= (runs.get(pid) ?? -1)),
  );
  const variables = await ownVariables(candidates.map(({ pid }) => pid));
  const marked = new Set<number>();
  const groups = new Set<string>();
  for (const [pid, own] of variables) {
    if (own === "hidden" || !own.has(marker)) continue;
    marked.add(pid);
    for (const variable of own) if (variable.startsWith(GROUP)) groups.add(variable);
  }
  // Not past a program without the marker: another project, for example.
  const own = candidates.filter(({ pid }) => marked.has(pid) || variables.get(pid) === "hidden");
  /** A program that hides its environment, such as a shell, counts when it started a marked one. */
  const leads = (top: number): boolean =>
    own.some(({ pid, parent }) => parent === top && (marked.has(pid) || leads(pid)));

  const found = new Set<number>();
  for (const { pid, parent, group, startedAt } of own) {
    const isKnown = known.get(pid)?.startedAt === startedAt;
    const isOwn = groups.has(`${GROUP}${group}`) || holders.has(pid);
    if (isKnown || (parent === 1 && isOwn && (marked.has(pid) || leads(pid)))) found.add(pid);
  }
  for (let size = -1; size !== found.size; ) {
    size = found.size;
    for (const { pid, parent } of own) if (found.has(parent)) found.add(pid);
  }
  return own.filter(({ pid }) => found.has(pid));
}

/** Certain only when the process list says so too: it is empty when ps couldn't run. */
export function isGone(run: Known, all: ProcessInfo[]): boolean {
  if (!all.some(({ pid }) => pid === process.pid)) return false;
  const found = all.find(({ pid }) => pid === run.pid);
  if (!found) return !isAlive(run.pid);
  // The run is recorded once its process is up. ps leaves out the milliseconds.
  return found.zombie || found.startedAt > run.startedAt + 1_000;
}

function ancestors(all: ProcessInfo[], pid: number): Set<number> {
  const parents = new Map(all.map((one) => [one.pid, one.parent]));
  const found = new Set<number>();
  for (let at: number | undefined = pid; at !== undefined && !found.has(at); at = parents.get(at)) {
    found.add(at);
  }
  return found;
}

/**
 * For the background proxy, which asks every second: ends the leftovers of a run soon after
 * it was cut off, while it is still clear what belongs together. Once for each run.
 */
export function watchLeftovers(
  registry: Registry,
  log: (message: string) => void,
): () => Promise<void> {
  const done = new Set<string>();
  let isBusy = false;
  return async () => {
    if (isBusy) return;
    isBusy = true;
    try {
      const { checkouts } = await registry.read();
      for (const checkout of checkouts) {
        const { name, run } = checkout;
        if (!run || done.has(runIdOf(run)) || isRunning(checkout)) continue;
        done.add(runIdOf(run));
        const message = await endLeftovers(registry, checkout);
        if (!message) continue;
        log(message);
        if (run.background) await addToOutput(name, message);
      }
    } catch {
      // The next start looks again.
    } finally {
      isBusy = false;
    }
  };
}
