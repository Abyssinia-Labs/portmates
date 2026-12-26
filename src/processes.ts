/** What runs on this machine, and what of it belongs to a project. */
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { answersOn, findListeners } from "./listeners.ts";
import { isAlive } from "./registry.ts";
import type { PortMapping } from "./types.ts";

export interface ProcessInfo {
  pid: number;
  parent: number;
  group: number;
  user: number;
  zombie: boolean;
  /** In whole seconds, as ms. Tells a process apart from a later one with the same pid. */
  startedAt: number;
  command: string;
}

/** With what it uses. ps tells that in the same look, at no extra cost. */
export interface MeasuredProcess extends ProcessInfo {
  /** The CPU time it has used since it began, in ms. */
  cpu: number;
  /** Its part of the Mac's memory in bytes, with what it shares with others. */
  resident: number;
}

/** Enough to recognise a process: its number alone can belong to another one later. */
export type Known = Pick<ProcessInfo, "pid" | "startedAt">;

export function portList(ports: PortMapping[]): string {
  return ports.map(({ publicPort, privatePort }) => `${publicPort}:${privatePort}`).join(",");
}

/** What every process of a checkout has in its environment. No other checkout has these ports. */
export const markerOf = (ports: PortMapping[]): string => `PORTMATES_PORTS=${portList(ports)}`;

/** In the environment of this run's processes only, not those of an earlier or later one. */
export const runIdOf = ({ pid, startedAt }: Known): string => `${pid}-${startedAt}`;

/**
 * The project's live processes: `roots`, everything below them, and processes
 * whose parent ended. Those last ones are found in `known`, or by being orphans
 * in the process group of its `portmates run` that carry the project's marker in
 * their environment. Daemons that left the group on purpose, such as an editor,
 * are not included.
 */
export async function projectProcesses(
  all: ProcessInfo[],
  run: number,
  roots: number[],
  ports: PortMapping[],
  known: Known[] = [],
): Promise<ProcessInfo[]> {
  const group = all.find(({ pid }) => pid === run)?.group;
  const knownStarts = new Map(known.map(({ pid, startedAt }) => [pid, startedAt]));
  const orphans = all.filter(({ pid, parent }) => parent === 1 && pid !== run);
  const inGroup = orphans.filter((orphan) => orphan.group === group);
  // Leading the group means only this run can have put orphans in it.
  const marked = group === run ? inGroup : await withMarker(inGroup, markerOf(ports));

  const found = new Set(marked.map(({ pid }) => pid));
  for (const { pid, parent, startedAt } of all) {
    if (knownStarts.get(pid) === startedAt) found.add(pid);
    if (roots.includes(pid) && (pid === run || parent === run)) found.add(pid);
  }
  for (let size = -1; size !== found.size; ) {
    size = found.size;
    for (const { pid, parent } of all) if (found.has(parent)) found.add(pid);
  }
  return all.filter(({ pid, zombie }) => found.has(pid) && !zombie);
}

/** Every process on this machine, or only the one with this pid. */
export async function listProcesses(pid?: number): Promise<MeasuredProcess[]> {
  const which = pid === undefined ? ["-ax"] : ["-p", String(pid)];
  const output = await ps([
    ...which,
    "-o",
    "pid=,ppid=,pgid=,uid=,stat=,rss=,time=,lstart=,ucomm=",
  ]);
  return output.split("\n").flatMap((line) => {
    // The start is five words, like "Tue Dec 22 22:33:52 2026".
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d:.]+)\s+((?:\S+\s+){4}\S+)\s+(.*?)\s*$/.exec(
        line,
      );
    if (!match) return [];
    const [
      ,
      pid,
      parent,
      group,
      user,
      state = "",
      resident,
      time = "",
      started = "",
      command = "",
    ] = match;
    return {
      pid: Number(pid),
      parent: Number(parent),
      group: Number(group),
      user: Number(user),
      zombie: state.startsWith("Z"),
      startedAt: Date.parse(`${started} UTC`),
      command,
      cpu: inMs(time),
      resident: Number(resident) * 1024,
    };
  });
}

/** The command and arguments of each process, which hold secrets: only for looking into them. */
export async function commandLines(
  pids: number[],
  { withEnvironment = false } = {},
): Promise<Map<number, string>> {
  const flags = withEnvironment ? "-Eww" : "-ww";
  const output = await ps([flags, "-o", "pid=,command=", "-p", pids.join(",")]);
  const lines = output.split("\n").map((line) => /^\s*(\d+)\s+(.*)$/.exec(line));
  return new Map(lines.flatMap((match) => (match ? [[Number(match[1]), match[2] ?? ""]] : [])));
}

/** How much CPU time each process has used since it began, in ms. */
export async function cpuTimes(pids: number[]): Promise<Map<number, number>> {
  const times = new Map<number, number>();
  for (const line of (await ps(["-o", "pid=,time=", "-p", pids.join(",")])).split("\n")) {
    const match = /^\s*(\d+)\s+([\d:.]+)\s*$/.exec(line);
    if (match?.[2]) times.set(Number(match[1]), inMs(match[2]));
  }
  return times;
}

/** Of "0:01.25", in minutes and seconds, with hours in front if there are any. */
const inMs = (time: string): number =>
  Math.round(time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) * 1000);

/**
 * What each process has of Portmates' own in its environment, like "PORTMATES_RUN=1-2".
 * "hidden": macOS doesn't show the environment of its own programs, such as /bin/sh. One
 * that ended isn't in the answer. Environments hold secrets: the rest goes nowhere.
 */
export async function ownVariables(pids: number[]): Promise<Map<number, Set<string> | "hidden">> {
  if (pids.length === 0) return new Map();
  // With -E the environment comes after the arguments, which can hold anything.
  const [plain, full] = await Promise.all([
    commandLines(pids),
    commandLines(pids, { withEnvironment: true }),
  ]);
  return new Map(
    [...full].map(([pid, line]): [number, Set<string> | "hidden"] => {
      const args = plain.get(pid);
      // It just became another program: too early to say.
      if (args === undefined || !line.startsWith(args)) return [pid, new Set<string>()];
      const environment = line.slice(args.length).trim();
      if (environment === "") return [pid, "hidden"];
      return [pid, new Set(environment.split(" ").filter((part) => part.startsWith("PORTMATES_")))];
    }),
  );
}

/** Programs that listen on these private ports and have the marker in their environment. */
export async function portHolders(ports: PortMapping[], marker: string): Promise<ProcessInfo[]> {
  const answers = await Promise.all(ports.map(({ privatePort }) => answersOn(privatePort)));
  if (!answers.includes(true)) return [];
  const listeners = await findListeners(ports.map(({ privatePort }) => privatePort));
  const holders = new Set(listeners.map(({ pid }) => pid));
  const found = (await listProcesses()).filter(({ pid }) => holders.has(pid));
  return withMarker(found, marker);
}

export async function withMarker(processes: ProcessInfo[], marker: string): Promise<ProcessInfo[]> {
  const variables = await ownVariables(processes.map(({ pid }) => pid));
  return processes.filter(({ pid }) => {
    const own = variables.get(pid);
    return own instanceof Set && own.has(marker);
  });
}

/** ps exits with 1 when a process it was asked about is gone: that is an answer too. */
function ps(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const env = { LC_ALL: "C", TZ: "UTC" };
    execFile("/bin/ps", args, { env, maxBuffer: 64 * 1024 * 1024 }, (_, stdout) => resolve(stdout));
  });
}

export function signalAll(processes: Known[], signal: NodeJS.Signals): void {
  for (const { pid } of processes) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

export async function gone(pids: number[], patience: number): Promise<void> {
  const deadline = Date.now() + patience;
  while (Date.now() < deadline && pids.some(isAlive)) await delay(20);
}
