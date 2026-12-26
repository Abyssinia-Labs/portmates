/** How much memory and CPU each running project uses. */
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import {
  type Known,
  listProcesses,
  type MeasuredProcess,
  projectProcesses,
  runIdOf,
} from "./processes.ts";
import type { Checkout, Usage } from "./types.ts";

/** As often as Activity Monitor. One look takes about 70 ms of CPU time. */
const LOOK_EVERY_MS = 5_000;

/** Sooner while a project's CPU isn't known yet, which takes two looks. */
const FIRST_LOOKS_MS = 1_500;

/** What is older says nothing about now: the Mac slept, or nobody asked for a while. */
const STALE_MS = 30_000;

const FOOTPRINTS_MS = 3_000;

export interface UsageWatch {
  /**
   * What was last measured of these running projects, by name. It answers at once: when it
   * is time for another look, that goes on by itself. One that isn't in the answer wasn't
   * measured yet, or can't be.
   */
  of(running: Checkout[]): Map<string, Usage>;
}

export interface UsageSources {
  /** Every process on this machine. Empty when that can't be told. */
  processes(): Promise<MeasuredProcess[]>;
  /** The memory of these processes in bytes, without those that macOS doesn't tell. */
  footprints(pids: number[]): Promise<Map<number, number>>;
}

interface Look {
  at: number;
  /** The CPU time of every process there was, also of those that belong to no project. */
  cpu: Map<string, number>;
  usages: Map<string, Usage>;
}

export function watchUsage(
  { processes, footprints }: UsageSources = {
    processes: listProcesses,
    footprints: readFootprints,
  },
): UsageWatch {
  let last: Look | null = null;
  let isLooking = false;
  let endedAt = Number.NEGATIVE_INFINITY;
  let asked = new Set<string>();

  const isFresh = (look: Look | null): look is Look =>
    look !== null && performance.now() - look.at < STALE_MS;

  const look = async (running: Checkout[]): Promise<Look | null> => {
    const began = performance.now();
    const all = await processes();
    // Somewhere in between. On a busy Mac ps can take a second.
    const at = (began + performance.now()) / 2;
    // Without this process in it, the list isn't complete.
    if (!all.some(({ pid }) => pid === process.pid)) return null;

    const own = await processesOf(running, all);
    const pids = [...own.values()].flatMap((some) => some.map(({ pid }) => pid));
    const memory = pids.length > 0 ? await footprints(pids) : new Map<number, number>();
    const cpu = new Map(all.map((one) => [runIdOf(one), one.cpu]));
    const before = isFresh(last) ? last : null;
    const usages = new Map(
      [...own].map(([run, some]): [string, Usage] => [
        run,
        {
          memory: sum(some.map(({ pid, resident }) => memory.get(pid) ?? resident)),
          cpu: before?.usages.has(run) ? cpuSince(before, some, at) : null,
        },
      ]),
    );
    return { at, cpu, usages };
  };

  return {
    of(running) {
      const found = isFresh(last) ? last.usages : new Map<string, Usage>();
      const isNew = (run: string) => !asked.has(run) || found.get(run)?.cpu === null;
      const pause = running.map(keyOf).some(isNew) ? FIRST_LOOKS_MS : LOOK_EVERY_MS;
      if (running.length > 0 && !isLooking && performance.now() - endedAt >= pause) {
        isLooking = true;
        asked = new Set(running.map(keyOf));
        void look(running)
          .catch(() => null)
          .then((result) => {
            last = result;
            isLooking = false;
            endedAt = performance.now();
          });
      }
      return new Map(
        running.flatMap((checkout) => {
          const usage = found.get(keyOf(checkout));
          return usage ? [[checkout.name, usage]] : [];
        }),
      );
    },
  };
}

/** Another run of the same project is something else. */
const keyOf = ({ name, run }: Checkout): string => `${name} ${run ? runIdOf(run) : ""}`;

/**
 * The processes of each project, `portmates run` included: everything that ends with it.
 * One that was started from inside another project only counts for itself.
 */
async function processesOf(
  running: Checkout[],
  all: MeasuredProcess[],
): Promise<Map<string, MeasuredProcess[]>> {
  const byPid = new Map(all.map((one) => [one.pid, one]));
  const found = await Promise.all(
    running.map(async (checkout) => {
      const { run, ports } = checkout;
      const top = run && byPid.get(run.pid);
      // The run is recorded once its process is up, and ps leaves out the milliseconds. A
      // later start is another process, which has the number by now.
      if (!top || top.startedAt > run.startedAt + 1_000) return [];
      const own = await projectProcesses(all, run.pid, [run.pid], ports);
      return [{ key: keyOf(checkout), pid: run.pid, pids: new Set(own.map(({ pid }) => pid)) }];
    }),
  );
  const projects = found.flat();
  return new Map(
    projects.map(({ key, pid, pids }) => {
      const inside = projects.filter((other) => other.pid !== pid && pids.has(other.pid));
      const isOwn = (one: number) => !inside.some((other) => other.pids.has(one));
      return [key, [...pids].filter(isOwn).flatMap((one) => byPid.get(one) ?? [])];
    }),
  );
}

/**
 * In percent of one core. A process that wasn't there before began since, so all of its time
 * counts. What one used that ended since is lost. A number that is used again belongs to a
 * process with another start, so it is a new one here.
 */
function cpuSince(before: Look, own: (Known & { cpu: number })[], at: number): number | null {
  const elapsed = at - before.at;
  if (elapsed <= 0) return null;
  const used = sum(own.map((one) => Math.max(0, one.cpu - (before.cpu.get(runIdOf(one)) ?? 0))));
  return Math.min(100 * availableParallelism(), (used / elapsed) * 100);
}

const sum = (numbers: number[]): number => numbers.reduce((total, one) => total + one, 0);

/**
 * Asks macOS for the "physical footprint" of each process, which Activity Monitor and top
 * show as its memory. top takes seconds for it, and ps doesn't have it. The number is at the
 * same place in every version of `struct rusage_info` in <libproc.h>.
 */
const SCRIPT = `
ObjC.bindFunction("proc_pid_rusage", ["int", ["int", "int", "void *"]]);
function run(pids) {
  const usage = $.NSMutableData.dataWithLength(96);
  return pids.flatMap((pid) => {
    if ($.proc_pid_rusage(Number(pid), 0, usage.mutableBytes) !== 0) return [];
    const footprint = usage.subdataWithRange($.NSMakeRange(72, 8));
    return [pid + " " + footprint.base64EncodedStringWithOptions(0).js];
  }).join("\\n");
}`;

/** Leaves out other users' processes, and those that ended. Empty when macOS can't be asked. */
export function readFootprints(pids: number[]): Promise<Map<number, number>> {
  return new Promise((resolve) => {
    const args = ["-l", "JavaScript", "-e", SCRIPT, ...pids.map(String)];
    execFile("/usr/bin/osascript", args, { timeout: FOOTPRINTS_MS }, (_, stdout) => {
      const lines = [...stdout.matchAll(/^(\d+) ([\w+/]{11}=)$/gm)];
      resolve(
        new Map(
          lines.map(([, pid, bytes = ""]) => [
            Number(pid),
            Number(Buffer.from(bytes, "base64").readBigUInt64LE()),
          ]),
        ),
      );
    });
  });
}
