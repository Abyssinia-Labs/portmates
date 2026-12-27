import { setTimeout as delay } from "node:timers/promises";
import { answersOn, findListeners, lookInside } from "./listeners.ts";
import { listProcesses, type ProcessInfo, projectProcesses } from "./processes.ts";
import { isOurProxy } from "./proxy/index.ts";
import { readStatus } from "./proxy/lock.ts";
import { isAlive, isRunning, openRegistry } from "./registry.ts";
import { cancelRestart } from "./restart.ts";
import { describe } from "./runner.ts";
import { type Checkout, PortmatesError, type Program, type StopReason } from "./types.ts";

/** A project's own cleaning up takes up to 9 seconds, see supervise in runner.ts. */
const PROJECT_MS = 15_000;
const PROGRAM_MS = 5_000;
const POLL_MS = 50;
/** How often to ask ps while waiting. Most programs end before the first time. */
const LOOK_MS = 1_000;

/** The program with this pid, or null when it has ended. */
export async function findProgram(pid: number): Promise<Program | null> {
  const [found, inside] = await Promise.all([findProcess(pid), lookInside(pid)]);
  if (!found) return null;
  const { startedAt } = found;
  // lsof can't look into other users' processes. ps can, but only knows a shorter name.
  return { pid, command: inside?.command ?? found.command, dir: inside?.dir ?? null, startedAt };
}

/**
 * Stops a running project and everything it started. Resolves once it has ended.
 * `how` says whether it is stopped alone or together with all others, which are
 * the ones to resume. "restart": nobody wants it to end, so nothing is noted about that.
 */
export async function stopProject(
  asked: Checkout,
  how: StopReason | "restart" = "one",
): Promise<void> {
  const { name } = asked;
  let checkout = asked;
  if (how === "one" || how === "all") {
    const registry = openRegistry();
    const { checkouts } = await registry.read();
    const isRestarting = checkouts.some((one) => one.name === name && one.restart);
    checkout = (isRestarting && (await cancelRestart(registry, name, how))) || asked;
    // Nothing runs at this moment, so no end of a run will say so.
    if (checkout !== asked && !isRunning(checkout)) return registry.releasePorts();
  }
  const { run, ports } = checkout;
  if (!run) return;
  // The record may be older than a later process that was given the same number.
  // The run is recorded once its process is up, and ps leaves out the milliseconds.
  const isTheRun = ({ startedAt }: ProcessInfo) => startedAt <= run.startedAt + 1000;
  const isUp = async () => {
    const found = await findProcess(run.pid);
    return found !== null && isTheRun(found);
  };
  if (!(await isUp())) return;
  // Before the signal, because the run looks at it when it ends. Stopping matters more, though.
  if (how !== "restart") {
    await openRegistry()
      .noteStop(name, run.pid, how)
      .catch(() => {});
  }
  // That can take a while when the registry is busy.
  if (!(await isUp())) return;

  const deadline = Date.now() + PROJECT_MS;
  // Only this one: it knows best what it started, and ends that itself.
  terminate(run.pid, name);
  if (!(await hasEnded(run.pid, isTheRun, deadline))) {
    throw new PortmatesError(
      `${name} (process ${run.pid}) hasn't ended after ${PROJECT_MS / 1000} seconds. ` +
        (run.background
          ? "To force it, run: "
          : "Press Ctrl-C in its terminal, up to three times. If that doesn't help, run: ") +
        `kill -9 ${run.pid} (its servers may then keep running)`,
    );
  }

  for (const { privatePort } of ports) {
    while (await answersOn(privatePort)) {
      if (Date.now() < deadline) {
        await delay(POLL_MS);
        continue;
      }
      const [holder] = await findListeners([privatePort]);
      throw new PortmatesError(
        `${name} has ended, but its port ${privatePort} is still in use by ` +
          `${holder ? `${describe(holder)}. Stop that with: kill ${holder.pid}` : "another program. Stop that one too."}`,
      );
    }
  }
}

/** Stops under way, so that asking twice doesn't signal twice: many programs then just drop out. */
const underWay = new Map<string, Promise<void>>();

/**
 * Asks a program that Portmates didn't start to quit. Resolves once it has ended.
 * Refuses when the pid is a different process by now, or no longer holds `port`.
 */
export function stopProgram(program: Program, port: number): Promise<void> {
  const key = `${program.pid} ${program.startedAt} ${port}`;
  let stop = underWay.get(key);
  if (!stop) {
    stop = askToQuit(program, port).finally(() => underWay.delete(key));
    underWay.set(key, stop);
  }
  return stop;
}

async function askToQuit(program: Program, port: number): Promise<void> {
  const { pid, startedAt } = program;
  // To kill(2), 0 and negative numbers are whole groups.
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new PortmatesError(`${pid} isn't a process that can be stopped. Nothing was stopped.`);
  }
  const who = describe(program);
  const isTheProgram = (found: ProcessInfo) => found.startedAt === startedAt;

  // The slow questions first, so that the process list is fresh when the signal goes out.
  const [listeners, { checkouts }, proxyAnswers] = await Promise.all([
    findListeners([port]),
    openRegistry().read(),
    isOurProxy(port),
  ]);
  const holders = new Set(listeners.map((listener) => listener.pid));
  const proxyPid = readStatus()?.pid;
  const all = await listProcesses();
  const found = all.find((other) => other.pid === pid);
  if (!found || found.zombie) {
    if (!found && isAlive(pid)) throw unreadable(pid);
    return;
  }
  if (!isTheProgram(found)) {
    throw new PortmatesError(
      `${who} has ended, and that number belongs to a different process now. Nothing was stopped.`,
    );
  }
  if (found.user !== process.getuid?.()) throw notYours(who);
  // A proxy that is only starting isn't in its lock file yet, but it answers.
  const isProxy = pid === proxyPid || (proxyAnswers && holders.has(pid) && holders.size === 1);
  if (pid === process.pid || isProxy) {
    throw new PortmatesError(
      `${who} is Portmates itself, which shares port ${port} between your projects. ` +
        "`portmates stop --all` stops your projects and gives their ports back.",
    );
  }
  for (const { name, run, ports } of checkouts.filter(isRunning)) {
    const runPid = run?.pid as number;
    const own = await projectProcesses(all, runPid, [runPid], ports);
    if (!own.some((other) => other.pid === pid)) continue;
    throw new PortmatesError(
      `${who} is part of ${name}, which is running. Stop the project instead: portmates stop ${name}`,
    );
  }
  if (!holders.has(pid)) {
    throw new PortmatesError(
      `${who} doesn't use port ${port} any more, so there is no need to stop it. Nothing was stopped.`,
    );
  }

  terminate(pid, who);
  if (await hasEnded(pid, isTheProgram, Date.now() + PROGRAM_MS)) return;
  throw new PortmatesError(
    `${who} was asked to quit, but hasn't ended after ${PROGRAM_MS / 1000} seconds. ` +
      `To force it, without a chance to save anything, run: kill -9 ${pid}`,
  );
}

async function findProcess(pid: number): Promise<ProcessInfo | null> {
  const [found] = await listProcesses(pid);
  if (!found && isAlive(pid)) throw unreadable(pid);
  // A zombie has ended, and only waits for its parent to notice.
  return found && !found.zombie ? found : null;
}

const unreadable = (pid: number): PortmatesError =>
  new PortmatesError(
    `Couldn't look up process ${pid}: /bin/ps gave no answer. Nothing was stopped. ` +
      `Run "/bin/ps -p ${pid}" to see whether it works on this Mac.`,
  );

const notYours = (who: string): PortmatesError =>
  new PortmatesError(
    `${who} belongs to another user of this Mac, so Portmates can't stop it. ` +
      "Stop it from that user's account, or ask an administrator.",
  );

/** SIGTERM to exactly this process. */
function terminate(pid: number, who: string): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EPERM") throw notYours(who);
    if (code !== "ESRCH") throw error;
  }
}

/** Whether the process has ended by the deadline. */
async function hasEnded(
  pid: number,
  isSame: (found: ProcessInfo) => boolean,
  deadline: number,
): Promise<boolean> {
  let nextLook = Date.now() + LOOK_MS;
  while (isAlive(pid)) {
    const now = Date.now();
    if (now >= Math.min(nextLook, deadline)) {
      // It may have ended all the same: its parent hasn't collected it yet, or
      // the number belongs to a later process.
      const found = await findProcess(pid);
      if (!found || !isSame(found)) return true;
      if (now >= deadline) return false;
      nextLook = Date.now() + LOOK_MS;
    }
    await delay(POLL_MS);
  }
  return true;
}
