/** Installs the packages of a worktree, as a part of its `portmates run`. See src/install.ts. */
import { type ChildProcess, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readOutput } from "./background.ts";
import {
  beginsInstall,
  endsInstall,
  explainFailure,
  findInstall,
  hashOf,
  type InstallFailure,
  isSameFolder,
  lookAtFolder,
  type NeededInstall,
  printedByInstall,
  stoppedInstalling,
} from "./install.ts";
import {
  gone,
  type Known,
  listProcesses,
  type ProcessInfo,
  runIdOf,
  signalAll,
  withMarker,
} from "./processes.ts";
import type { Checkout, Installed, Registry, StartCommand } from "./types.ts";

/** Long enough for a big project on a slow connection. After it, something waits for an answer. */
const LIMIT_MS = 15 * 60_000;
/** How long it may take to stop by itself, as npm needs to clean up, then after SIGKILL. */
const TERM_MS = 5_000;
const KILL_MS = 2_000;
const WAIT_MS = 250;

export interface InstallOptions {
  registry: Registry;
  checkout: Checkout;
  /** The `portmates run` that this is a part of, and its process group. */
  run: Known;
  group: number;
  /** What starts afterwards. */
  next: StartCommand;
  background: boolean;
  /** Somebody said yes to this one time, whatever is chosen. */
  isAsked: boolean;
  stop: { first: NodeJS.Signals | null; received(count: number): Promise<void> };
  say(message: string): void;
  limitMs?: number;
}

/**
 * Installs what the project needs, if a person chose that. "ready": its command can start.
 * It says itself why it can't.
 */
export async function installPackages(options: InstallOptions): Promise<"ready" | "failed"> {
  const { registry, checkout, run, next, background, isAsked, stop, say } = options;
  const { name } = checkout;
  let isWaiting = false;
  for (;;) {
    const { checkouts } = await registry.read();
    const needed = await findInstall(checkout, checkouts);
    if (!needed || !(needed.isChosen || isAsked)) {
      if (isWaiting) await registry.noteInstalled(name, run.pid, { isReady: true });
      return "ready";
    }
    const { dir, command } = needed;
    const install = { command, dir, startedAt: Date.now(), next };
    if (await registry.noteInstalling(name, run.pid, install, background)) {
      const before = checkouts.find((one) => one.installed?.dir === dir)?.installed;
      return carryOut(options, needed, before);
    }
    if (!isWaiting) say(`Waiting for ${needed.busy ?? "another project"}, which installs them.`);
    isWaiting = true;
    await Promise.race([delay(WAIT_MS), stop.received(1)]);
    if (stop.first) {
      say(stoppedInstalling(name));
      return "failed";
    }
  }
}

async function carryOut(
  options: InstallOptions,
  needed: NeededInstall,
  before: Installed | undefined,
): Promise<"ready" | "failed"> {
  const { registry, checkout, run, background, stop, say, limitMs = LIMIT_MS } = options;
  const { name } = checkout;
  const { dir, lockfile, command, why } = needed;
  const at = Date.now();
  // Before it runs: a lockfile that changes meanwhile is then a changed one.
  const hash = await hashOf(dir, lockfile);
  // Bun takes half a package for a whole one, so what an earlier install left has to go.
  if (why === "unfinished") await rm(join(dir, "node_modules"), { recursive: true, force: true });
  const untouched = await lookAtFolder(dir);
  say(beginsInstall(name, command));

  const failure = stop.first ? null : await install(options, needed, limitMs);
  if (failure === "done") {
    const installed = { dir, at, lockfile: hash, folder: await lookAtFolder(dir) };
    await registry.noteInstalled(name, run.pid, { isReady: true, installed });
    say(endsInstall(Date.now() - at));
    return "ready";
  }

  const folder = await lookAtFolder(dir);
  // It gave up before it changed anything, so what was whole before still is.
  const isWhole = why === "changed" && before && isSameFolder({ folder: untouched }, folder);
  const installed = isWhole ? before : { dir, at, folder };
  await registry.noteInstalled(name, run.pid, { isReady: false, installed });
  if (failure) {
    const printed = background ? printedByInstall(await readOutput(name).catch(() => "")) : null;
    say(explainFailure(name, needed, failure, printed));
  } else {
    say(stoppedInstalling(name));
  }
  return "failed";
}

/** Null: it was stopped. Whatever it started has ended then, and also when it failed. */
async function install(
  { run, group, background, stop }: InstallOptions,
  { dir, command }: NeededInstall,
  limitMs: number,
): Promise<"done" | InstallFailure | null> {
  const [program = "", ...args] = command;
  const child = spawn(program, args, {
    cwd: dir,
    env: installEnv(run, group),
    // In the background nobody can answer, so a question has to end it at once.
    stdio: [background ? "ignore" : "inherit", "inherit", "inherit"],
  });
  const exited = new Promise<number>((resolve) => {
    child.once("exit", (code) => resolve(code ?? 1));
  });
  const problem = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    child.once("spawn", () => resolve(null));
    child.once("error", resolve);
  });
  if (problem) {
    const reason =
      problem.code === "ENOENT"
        ? `Couldn't find the command "${program}". Check that it is installed, and that a new terminal finds it.`
        : `Couldn't start "${program}": ${problem.message}.`;
    return { kind: "program", reason };
  }

  const limit = new AbortController();
  const how = await Promise.race([
    exited,
    stop.received(1).then(() => "stopped" as const),
    delay(limitMs, "slow" as const, { signal: limit.signal }).catch(() => "slow" as const),
  ]);
  limit.abort();
  if (how === 0) return "done";
  await endAll(child, run, stop);
  if (stop.first) return null;
  if (how === "slow") return { kind: "slow", minutes: Math.round(limitMs / 60_000) };
  return { kind: "ended", code: typeof how === "number" ? how : 1 };
}

/** Ends the install and all that it started. Nothing else of this run is there yet. */
async function endAll(child: ChildProcess, run: Known, stop: InstallOptions["stop"]) {
  const known = new Map<number, number>();
  // Ctrl-C in a terminal has reached all of them already.
  const isTold = stop.first === "SIGINT" && Boolean(process.stdin.isTTY);
  for (const signal of [...(isTold ? [null] : []), "SIGTERM", "SIGKILL"] as const) {
    const left = belonging(await listProcesses(), child, run, known);
    const marked = await withMarker(left.others, `PORTMATES_RUN=${runIdOf(run)}`);
    const all = [...left.own, ...marked];
    if (all.length === 0) return;
    for (const { pid, startedAt } of all) known.set(pid, startedAt);
    if (signal) signalAll(all, signal);
    await Promise.race([
      gone(
        all.map(({ pid }) => pid),
        signal === "SIGKILL" ? KILL_MS : TERM_MS,
      ),
      // Another Ctrl-C means "hurry".
      ...(signal === "SIGKILL" ? [] : [stop.received(isTold && !signal ? 2 : 3)]),
    ]);
  }
}

/** What is below the install, or was. `others`: what may have moved away from it. */
function belonging(
  all: ProcessInfo[],
  child: ChildProcess,
  run: Known,
  known: Map<number, number>,
): { own: ProcessInfo[]; others: ProcessInfo[] } {
  const live = all.filter(({ pid, zombie }) => !zombie && pid !== run.pid);
  const own = new Set<number>();
  for (const { pid, parent, group, startedAt } of live) {
    if (pid === child.pid && parent === run.pid) own.add(pid);
    if (known.get(pid) === startedAt) own.add(pid);
    // Leading the group means that only this run can have put orphans in it.
    if (parent === 1 && group === run.pid) own.add(pid);
  }
  for (let size = -1; size !== own.size; ) {
    size = own.size;
    for (const { pid, parent } of live) if (own.has(parent)) own.add(pid);
  }
  return {
    own: live.filter(({ pid }) => own.has(pid)),
    // Starts are in whole seconds.
    others: live.filter(({ pid, startedAt }) => !own.has(pid) && startedAt + 1_000 > run.startedAt),
  };
}

const HOOK = /\s*--require (?:"(?:[^"\\]|\\.)*port-hook[^"/]*\.cjs"|\S*port-hook[^\s/]*\.cjs)/g;

/**
 * No port and no port hook: nothing that installs has to listen where the project does. The
 * run's marker stays, by which what a killed run left behind is found.
 */
function installEnv(run: Known, group: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const own of ["BACKGROUND", "OUTPUT", "EXTRAS", "INSTALL", "RESTART", "PORTS"]) {
    delete env[`PORTMATES_${own}`];
  }
  delete env.PORT;
  // From a terminal that another project opened, for example.
  const options = env.NODE_OPTIONS?.replace(HOOK, "").trim();
  if (options) env.NODE_OPTIONS = options;
  else delete env.NODE_OPTIONS;
  return { ...env, PORTMATES_RUN: runIdOf(run), PORTMATES_GROUP: String(group) };
}
