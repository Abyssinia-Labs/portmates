import type { Stats } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  findGit,
  findProject,
  type Git,
  inMain,
  isMissing,
  isObject,
  readBranch,
} from "./config.ts";
import { managerFor } from "./dependencies.ts";
import { findWrongPort, printable } from "./elsewhere.ts";
import { outputFile } from "./paths.ts";
import {
  beganAt,
  isAlive,
  isInstalling,
  isScriptName,
  nameFor,
  probe,
  startOf,
  wantsResume,
  watchRunning,
} from "./registry.ts";
import { isBetween, restartingSince } from "./restart.ts";
import {
  type Checkout,
  type Extra,
  IDLE_HOURS,
  type Listener,
  type PortHolder,
  type PortMapping,
  PortmatesError,
  type Program,
  type ProjectStatus,
  type Registry,
  type RegistryState,
  type StartCommand,
  type Status,
  type WorktreeChoice,
} from "./types.ts";
import { type UsageWatch, watchUsage } from "./usage.ts";

export interface StatusSources {
  registry: Registry;
  isRunning(checkout: Checkout): boolean;
  isOurProxy(port: number): Promise<boolean>;
  findListeners(ports: number[]): Promise<Listener[]>;
  findProgram(pid: number): Promise<Program | null>;
  /** Every process on this machine: pid to parent pid. */
  parents(): Promise<Map<number, number>>;
}

/** How long a project may take before not answering is worth pointing out. */
const STARTING_MS = 60_000;

/** What was running longer ago than this is no longer what somebody wants back. */
const RESUME_MS = 7 * 24 * 3600_000;

/** How long a holder is taken to be the same, as long as its process is there. */
const LOOK_AGAIN_MS = 30_000;

interface Kept {
  holder: PortHolder;
  until: number;
  /** Whether what was found is still there. The port was already seen to answer. */
  isSame(running: Checkout[]): boolean;
}

/** What earlier reads found out about ports that our proxy doesn't have. */
type Memory = Map<number, Kept>;

/**
 * Reads everything the dashboard shows, and changes nothing. Without `usage`: that takes
 * two looks some time apart, and slow programs.
 */
export function readStatus(sources: StatusSources): Promise<Status> {
  return read(sources, new Map(), new Map(), () => true);
}

export interface StatusWatch {
  read(): Promise<Status>;
  /** Makes the next read look at everything afresh, after something was changed. */
  forget(): void;
}

/**
 * A readStatus for asking every few seconds. It remembers who holds a port,
 * because finding that out starts slow programs.
 *
 * `proxyPorts` are the ports our proxy says it has. Only those are asked whether
 * they are our proxy: an outside program would log that request every time.
 *
 * `usage` measures what the projects use. A read never waits for that, and has what was
 * measured last. forget() leaves it alone: it is about one run, so it can't become wrong.
 */
export function watchStatus(
  sources: StatusSources,
  proxyPorts: () => number[],
  usage: UsageWatch = watchUsage(),
): StatusWatch {
  let memory: Memory;
  let isRunning: StatusSources["isRunning"];
  let folders: Folders;
  const forget = () => {
    // New ones, so that a read still under way can't put old answers into them.
    memory = new Map();
    folders = new Map();
    isRunning = watchRunning(sources.isRunning);
  };
  forget();
  return {
    forget,
    async read() {
      const claimed = new Set(proxyPorts());
      const mayBeProxy = (port: number) => claimed.has(port);
      const status = await read({ ...sources, isRunning }, memory, folders, mayBeProxy);
      return withUsage(status, usage);
    },
  };
}

function withUsage(status: Status, watch: UsageWatch): Status {
  const isUp = ({ state }: ProjectStatus) => state !== "stopped" && state !== "failed";
  const usages = watch.of(status.projects.filter(isUp).map(({ checkout }) => checkout));
  const projects = status.projects.map((project) => {
    const usage = isUp(project) ? usages.get(project.checkout.name) : undefined;
    return usage ? { ...project, usage } : project;
  });
  return { ...status, projects };
}

/**
 * `findListeners`, `parents` and `findProgram` start slow programs, so they are
 * left alone unless something unknown answers on a public port.
 */
async function read(
  sources: StatusSources,
  memory: Memory,
  folders: Folders,
  mayBeProxy: (port: number) => boolean,
): Promise<Status> {
  const state = await sources.registry.read();
  const running = state.checkouts.filter((checkout) => sources.isRunning(checkout));
  const ports = publicPorts(state.checkouts);
  const up = state.checkouts.filter((one) => running.includes(one) || isBetween(one));
  const [{ projects, resume }, holders] = await Promise.all([
    lookAtProjects(state.checkouts, up, folders),
    findHolders(sources, state, running, ports, memory, mayBeProxy),
  ]);
  return {
    projects,
    ports: ports.map((port) => ({ port, holder: holders.get(port) ?? { kind: "nobody" } })),
    plainLocalhost: state.plainLocalhost ?? [],
    resume: up.length === 0 ? resume : [],
    idleHours: state.idleHours ?? IDLE_HOURS,
  };
}

/** The part of the status about projects, without who holds which port. */
export async function readProjects({
  registry,
  isRunning,
}: Pick<StatusSources, "registry" | "isRunning">): Promise<Projects> {
  const { checkouts } = await registry.read();
  const up = checkouts.filter((checkout) => isRunning(checkout) || isBetween(checkout));
  return lookAtProjects(checkouts, up, new Map());
}

export interface Projects {
  /** In the same order as in Status. */
  projects: ProjectStatus[];
  /** The ones to resume, whether or not something else runs. */
  resume: string[];
}

async function lookAtProjects(
  checkouts: Checkout[],
  running: Checkout[],
  folders: Folders,
): Promise<Projects> {
  const others = checkouts.filter((checkout) => !running.includes(checkout));
  const sorted = [
    ...running.toSorted((a, b) => runningSince(a) - runningSince(b) || byName(a, b)),
    ...others.toSorted((a, b) => lastUsed(b) - lastUsed(a) || byName(a, b)),
  ];
  const outputs = await namesWithOutput();
  const resume = new Set<string>();
  const projects = await Promise.all(
    sorted.map(async (checkout): Promise<ProjectStatus> => {
      const { name, run, lastRun, restart } = checkout;
      const folder = await lookInto(checkout.dir, folders);
      const mainDir = folder.git?.mainDir;
      // What is left of a worktree that git has forgotten seems to belong to the main checkout.
      const isLeftover = checkout.mainDir !== undefined && mainDir === undefined;
      const about = {
        // Registered before this was kept, but its folder still says it.
        checkout: mainDir === undefined ? checkout : { ...checkout, mainDir },
        ...(folder.branch !== null && !isLeftover && { branch: folder.branch }),
        ...(folder.gone && { gone: true }),
        ...(folder.git && mainDir === undefined && !isLeftover && { isMain: true as const }),
      };
      const { start, worktreeChoice } = await lookForStartIn(folder, about.checkout, checkouts);
      if (running.includes(checkout)) {
        // What is kept is from an earlier run when this one has a terminal.
        const hasOutput = (run ?? restart)?.background === true && outputs.has(name);
        if (isInstalling(checkout)) return { ...about, state: "installing", hasOutput };
        const since = restartingSince(checkout);
        const silent = await silentApps(checkout);
        // Its old server may still answer.
        const isBack = silent.length === 0 || (run?.elsewhere ?? []).length > 0;
        if (since !== null && (!isBack || isBetween(checkout))) {
          const restarting = { state: "starting" as const, restartingSince: since };
          return { ...about, ...restarting, hasOutput, ...(worktreeChoice && { worktreeChoice }) };
        }
        const elsewhere = silent.length > 0 ? (run?.elsewhere ?? []) : [];
        return {
          ...about,
          state: silent.length === 0 ? "ready" : isYoung(checkout) ? "starting" : "silent",
          hasOutput,
          ...(worktreeChoice && { worktreeChoice }),
          ...(elsewhere.length > 0 && {
            wrongPort: await findWrongPort(checkout, silent, elsewhere, checkouts),
          }),
        };
      }
      const isRecent = Date.now() - lastUsed(checkout) < RESUME_MS;
      if (isRecent && lastRun && wantsResume(checkout) && (await isFolder(lastRun.cwd))) {
        resume.add(name);
      }
      return {
        ...about,
        state: lastRun?.failed ? "failed" : "stopped",
        hasOutput: outputs.has(name),
        ...(start && { start }),
        ...(worktreeChoice && { worktreeChoice }),
      };
    }),
  );
  return { projects, resume: sorted.map(({ name }) => name).filter((name) => resume.has(name)) };
}

const runningSince = ({ run, restart }: Checkout): number => run?.startedAt ?? restart?.at ?? 0;

/** A run that crashed is still recorded, and may be older than keeping the last one. */
export const lastUsed = ({ run, lastRun }: Checkout): number =>
  Math.max(run?.startedAt ?? 0, run?.usedAt ?? 0, lastRun?.endedAt ?? lastRun?.startedAt ?? 0);

const byName = (a: Checkout, b: Checkout): number => (a.name < b.name ? -1 : 1);

const isYoung = ({ run }: Checkout): boolean =>
  run !== null && Date.now() - beganAt(run) < STARTING_MS;

/** The apps of a running project that don't answer. */
export async function silentApps({ ports }: Checkout): Promise<PortMapping[]> {
  const answers = await Promise.all(
    ports.map(({ privatePort }) => probe("127.0.0.1", privatePort)),
  );
  return ports.filter((_, i) => answers[i] !== "open");
}

/** The projects that have something in their output file. */
async function namesWithOutput(): Promise<Set<string>> {
  let files: string[];
  try {
    files = await readdir(dirname(outputFile("any")));
  } catch (error) {
    if (isMissing(error)) return new Set();
    throw error;
  }
  const names = files.filter((file) => file.endsWith(".log")).map((file) => file.slice(0, -4));
  const infos = await Promise.all(names.map((name) => infoOf(outputFile(name))));
  return new Set(names.filter((_, i) => (infos[i]?.size ?? 0) > 0));
}

/** Null when it isn't there, or can't be looked at. */
const infoOf = (path: string): Promise<Stats | null> => stat(path).catch(() => null);

const isFolder = async (path: string): Promise<boolean> =>
  (await infoOf(path))?.isDirectory() === true;

/** What a project's folder says. */
interface Folder {
  dir: string;
  /** Its details, or null unless it is a folder that can be looked at. */
  info: Stats | null;
  /** It isn't there, as opposed to not being readable. */
  gone: boolean;
  git: Git | null;
  branch: string | null;
  /** What earlier looks found, for as long as the folder stays the same. */
  kept: KeptFolder;
}

interface KeptFolder {
  version: string;
  git: Git | null;
  scripts?: { version: string; found: Script[] };
}

/** Finding the repository and reading package.json take several files each, so they are kept. */
type Folders = Map<string, KeptFolder>;

async function lookInto(dir: string, folders: Folders): Promise<Folder> {
  let info: Stats | null = null;
  let gone = false;
  try {
    info = await stat(dir);
  } catch (error) {
    gone = isMissing(error);
  }
  if (!info?.isDirectory()) {
    folders.delete(dir);
    const kept = { version: "", git: null };
    return { dir, info: null, gone, git: null, branch: null, kept };
  }

  // Replacing .git changes the folder. What it says can change too, and then HEAD isn't there.
  const version = `${info.ino} ${info.ctimeMs}`;
  let kept = folders.get(dir);
  let branch = kept?.version === version ? await branchOf(kept.git) : undefined;
  if (!kept || branch === undefined) {
    const git = await findGit(dir).catch(() => null);
    kept = { version, git };
    folders.set(dir, kept);
    branch = await branchOf(git);
  }
  return { dir, info, gone, git: kept.git, branch: branch ?? null, kept };
}

/** Undefined when it can't be read, null when there is none. */
const branchOf = async (git: Git | null): Promise<string | null | undefined> =>
  git && readBranch(git).catch(() => undefined);

export type Start = NonNullable<ProjectStatus["start"]>;

type Startable = Pick<Checkout, "dir" | "setup" | "lastRun">;

/** How to start a project. Without `start`, nothing says it, or `worktreeChoice` is missing there. */
export type FoundStart = Pick<ProjectStatus, "start" | "worktreeChoice">;

/**
 * How to start a project, by the order in docs/architecture.md. Null: nothing says it.
 * Throws for a worktree without the script that was chosen for it: that one must not be
 * started with anything else, and the message says so.
 */
export async function findStart(checkout: Startable, checkouts: Checkout[]): Promise<Start | null> {
  const { start, worktreeChoice } = await lookForStart(checkout, checkouts);
  if (!worktreeChoice?.isMissing) return start ?? null;
  const name = checkouts.find(({ dir }) => dir === checkout.dir)?.name;
  const named = name === undefined ? "" : ` ${name}`;
  const { script, main } = worktreeChoice;
  throw new PortmatesError(
    `${name ?? "This worktree"} can't be started: the worktrees of ${main} start with ` +
      `${printable(script)}, and this one has no script with that name in its package.json. ` +
      "It isn't started with anything else instead. Its branch may be older than the script.\n" +
      `Choose a script for it: portmates setup${named} --start <script>\n` +
      `Or run a command this time: portmates start${named} -- <command>`,
  );
}

/** As findStart, for who only wants to know: it never throws because of a missing script. */
export async function lookForStart(
  checkout: Startable,
  checkouts: Checkout[],
): Promise<FoundStart> {
  return lookForStartIn(await lookInto(checkout.dir, new Map()), checkout, checkouts);
}

/**
 * How to start a project again after everything was stopped: exactly as it ran, unless a
 * choice for the worktrees of its main checkout counts there. Throws as findStart does.
 */
export async function findStartAgain(
  checkout: Checkout,
  checkouts: Checkout[],
): Promise<(StartCommand & { from?: Start["from"] }) | null> {
  const { worktreeChoice } = await lookForStart(checkout, checkouts);
  const { lastRun } = checkout;
  if (worktreeChoice) return findStart(checkout, checkouts);
  return lastRun ? startOf(lastRun) : null;
}

async function lookForStartIn(
  folder: Folder,
  { dir, setup, lastRun }: Startable,
  checkouts: Checkout[],
): Promise<FoundStart> {
  if (!folder.info) return {};
  // Whatever the command is, its extras are the ones chosen for this very checkout.
  const extras: Extra[] = setup?.extras ?? [];
  const as = ({ command, cwd }: StartCommand, from: Start["from"]): FoundStart => ({
    start: {
      ...startOf({ command, cwd, extras }),
      guessed: from === "main" || from === "package",
      from,
    },
  });
  const isThere = async ({ cwd }: StartCommand) => cwd === dir || (await isFolder(cwd));

  if (setup?.start && (await isThere(setup.start))) return as(setup.start, "setup");
  const { name: main = "", worktreeScript } = mainOf(folder, checkouts) ?? {};
  if (worktreeScript !== undefined) {
    const worktreeChoice: WorktreeChoice = { script: worktreeScript, main };
    const script = (await scriptsIn(folder)).find(({ name }) => name === worktreeScript);
    if (!script) return { worktreeChoice: { ...worktreeChoice, isMissing: true } };
    return { ...as({ command: script.command, cwd: dir }, "worktrees"), worktreeChoice };
  }
  if (lastRun && (await isThere(lastRun))) return as(lastRun, "last");
  const usual = startOfMain(folder, checkouts);
  if (usual && (await isThere(usual))) return as(usual, "main");
  const scripts = await scriptsIn(folder);
  const script = ["dev", "start"].flatMap((name) => scripts.find((one) => one.name === name) ?? []);
  return script[0] ? as({ command: script[0].command, cwd: dir }, "package") : {};
}

/** The registered checkout that is in the main checkout what this folder is in its worktree. */
export async function findMain(dir: string, checkouts: Checkout[]): Promise<Checkout | null> {
  return mainOf(await lookInto(dir, new Map()), checkouts);
}

function mainOf({ dir, git }: Folder, checkouts: Checkout[]): Checkout | null {
  if (git?.mainDir === undefined) return null;
  const place = inMain(dir, git.top, git.mainDir);
  return checkouts.find((checkout) => checkout.dir === place) ?? null;
}

/** How the main checkout is started, with the folder translated into the worktree. */
function startOfMain(folder: Folder, checkouts: Checkout[]): StartCommand | null {
  const main = mainOf(folder, checkouts);
  const start = main?.setup?.start ?? main?.lastRun;
  const { top, mainDir } = folder.git ?? {};
  if (!start || top === undefined || mainDir === undefined) return null;
  if (start.command.some((part) => namesFolder(part, mainDir))) return null;
  const inside = relative(mainDir, start.cwd);
  if (inside === ".." || inside.startsWith("../") || isAbsolute(inside)) return null;
  return { command: start.command, cwd: join(top, inside) };
}

/** Whether a part of a command says this folder, or something in it, with ~ or $HOME too. */
function namesFolder(part: string, dir: string): boolean {
  const own = homedir();
  const inHome = dir.startsWith(`${own}/`) ? dir.slice(own.length) : null;
  const spellings =
    inHome === null ? [dir] : [dir, `~${inHome}`, `$HOME${inHome}`, `\${HOME}${inHome}`];
  return spellings.some((spelling) =>
    // "/code/shop" isn't meant in "/code/shop-tools".
    part
      .split(spelling)
      .slice(1)
      .some((rest) => !/^[\w.-]/.test(rest)),
  );
}

/** One of the scripts in a package.json, and what to type to run it. */
export interface Script {
  name: string;
  text: string;
  command: string[];
}

/** The scripts that can be chosen for the project in `dir`, in the file's order. Never throws. */
export async function readScripts(dir: string): Promise<Script[]> {
  return scriptsIn(await lookInto(dir, new Map()));
}

async function scriptsIn({ dir, info, kept }: Folder): Promise<Script[]> {
  const file = info && (await infoOf(join(dir, "package.json")));
  if (!file?.isFile()) return [];
  // A lock file that comes or goes changes the folder, so two looks replace reading everything.
  const version = [info?.ctimeMs, file.ino, file.ctimeMs, file.size].join(" ");
  if (kept.scripts?.version !== version) {
    kept.scripts = { version, found: await parseScripts(dir).catch(() => []) };
  }
  return kept.scripts.found;
}

async function parseScripts(dir: string): Promise<Script[]> {
  // A link could lead out of the project, whose own folder is all that counts.
  const file = await realpath(join(dir, "package.json"));
  if (!file.startsWith(join(dir, "/"))) return [];
  const content: unknown = JSON.parse(await readFile(file, "utf8"));
  const scripts = isObject(content) && isObject(content.scripts) ? content.scripts : {};
  const files = await readdir(dir);
  const manager = managerFor(files);
  return Object.entries(scripts).flatMap(([name, text]) =>
    typeof text === "string" && text.trim() !== "" && isScriptName(name)
      ? [{ name, text, command: [manager, "run", name] }]
      : [],
  );
}

/** The ports that somebody has. */
async function findHolders(
  sources: StatusSources,
  state: RegistryState,
  running: Checkout[],
  ports: number[],
  memory: Memory,
  mayBeProxy: (port: number) => boolean,
): Promise<Map<number, PortHolder>> {
  const holders = new Map<number, PortHolder>();
  const foreign: number[] = [];
  await Promise.all(
    ports.map(async (port) => {
      const kept = memory.get(port);
      memory.delete(port);
      if (mayBeProxy(port) && (await sources.isOurProxy(port))) {
        holders.set(port, { kind: "proxy" });
      } else if (await isTaken(port)) {
        if (kept && kept.until > performance.now() && kept.isSame(running)) {
          holders.set(port, kept.holder);
          memory.set(port, kept);
        } else {
          foreign.push(port);
        }
      }
    }),
  );
  if (foreign.length === 0) return holders;

  const look = await lookAt(foreign, running, sources);
  const lookAgain = (port: number) => lookAt([port], running, sources);
  await Promise.all(
    foreign.map(async (port) => {
      // This asks for our proxy again, so one that was only slow isn't taken for a stranger.
      const listening = await whoListens(port, look, lookAgain, sources.isOurProxy, isTaken);
      if (listening.proxy) return holders.set(port, { kind: "proxy" });
      const found = listening.unseen
        ? { holder: { kind: "unknown" } as const, isSame: () => true }
        : await holderAmong(sources, state, listening);
      if (!found) return; // It ended while we looked.
      holders.set(port, found.holder);
      memory.set(port, { ...found, until: performance.now() + LOOK_AGAIN_MS });
    }),
  );
  return holders;
}

/** Whether anything on this Mac answers on the port. */
export async function isTaken(port: number): Promise<boolean> {
  const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => probe(host, port)));
  return answers.some((answer) => answer !== "closed");
}

/** The one that visitors of localhost reach, when there are several. */
async function holderAmong(
  sources: StatusSources,
  state: RegistryState,
  { projects, others }: Listening,
): Promise<Omit<Kept, "until"> | null> {
  const listeners = [...projects.map(({ listener }) => listener), ...others];
  listeners.sort((a, b) => reach(a) - reach(b));
  for (const listener of listeners) {
    const { pid } = listener;
    const owner = projects.find((project) => project.listener === listener)?.owner;
    if (owner) {
      // After its run ended, a server left behind no longer counts as the project's.
      const isSameRun = ({ name, run }: Checkout) =>
        name === owner.name &&
        run?.pid === owner.run?.pid &&
        run?.startedAt === owner.run?.startedAt;
      return {
        holder: { kind: "project", name: owner.name },
        isSame: (running) => isAlive(pid) && running.some(isSameRun),
      };
    }
    const program = await sources.findProgram(pid);
    if (!program) continue;
    const about = await belongsTo(program, state);
    return { holder: { kind: "program", ...about, program }, isSame: () => isAlive(pid) };
  }
  return null;
}

/** macOS prefers a socket on the exact address over one on every interface. */
const reach = ({ address }: Listener): number =>
  address === "127.0.0.1" ? 0 : address === "*" ? 1 : 2;

/** What to call a program from outside, and the registered project whose folder it runs in. */
async function belongsTo(
  { dir, command }: Program,
  state: RegistryState,
): Promise<{ name: string; project?: string }> {
  if (dir === null) return { name: command };
  try {
    const project = await findProject(dir);
    const known = state.checkouts.find((checkout) => checkout.dir === project.dir);
    if (known) return { name: known.name, project: known.name };
    // Any folder can be run as a project, but a database's data folder isn't one.
    return { name: project.marked ? nameFor(project, state) : command };
  } catch {
    return { name: command }; // The folder is gone or unreadable, or its portmates.json is broken.
  }
}

/** A program that Portmates didn't start, and which of the ports asked about it has. */
export interface Outside {
  program: Program;
  ports: number[];
}

/**
 * The programs from a project's own folder that have one of its public ports, although
 * Portmates didn't start them. Also one that shares the port with our proxy.
 */
export async function findOutside(
  dir: string,
  ports: number[],
  running: Checkout[],
  sources: Pick<StatusSources, "findListeners" | "findProgram" | "parents"> & {
    isTaken(port: number): Promise<boolean>;
  },
): Promise<Outside[]> {
  const answers = await Promise.all(ports.map((port) => sources.isTaken(port)));
  const taken = ports.filter((_, i) => answers[i]);
  if (taken.length === 0) return [];
  const { listeners, ownerOf } = await lookAt(taken, running, sources);
  const strangers = listeners.filter((listener) => !ownerOf(listener));
  const pids = [...new Set(strangers.map(({ pid }) => pid))];
  const found = await Promise.all(
    pids.map(async (pid): Promise<Outside[]> => {
      const program = await sources.findProgram(pid);
      if (!program || program.dir === null) return [];
      // Its folder can be gone, or have a broken portmates.json.
      const project = await findProject(program.dir).catch(() => null);
      if (project?.dir !== dir) return [];
      const own = strangers.filter((listener) => listener.pid === pid).map(({ port }) => port);
      return [{ program, ports: [...new Set(own)].sort((a, b) => a - b) }];
    }),
  );
  return found.flat();
}

// Shared with `doctor`, so the two can't disagree about who holds a port.

/** By number: each public port of these projects, or the usual one when there are none. */
export function publicPorts(checkouts: Checkout[]): number[] {
  const ports = checkouts.flatMap((checkout) => checkout.ports.map(({ publicPort }) => publicPort));
  return ports.length === 0 ? [3000] : [...new Set(ports)].sort((a, b) => a - b);
}

export type OwnerOf = (listener: Listener) => Checkout | undefined;

/** What listens on some ports at one moment, and which running project it belongs to. */
export interface Look {
  listeners: Listener[];
  ownerOf: OwnerOf;
}

export async function lookAt(
  ports: number[],
  running: Checkout[],
  { findListeners, parents }: Pick<StatusSources, "findListeners" | "parents">,
): Promise<Look> {
  const listeners = await findListeners(ports);
  // Afterwards, so that every process found above is in it.
  const tree = listeners.length > 0 && running.length > 0 ? await parents() : new Map();
  return { listeners, ownerOf: owners(running, tree) };
}

/** Finds the running checkout whose `portmates run` started a process, directly or not. */
function owners(running: Checkout[], parents: Map<number, number>): OwnerOf {
  const byPid = new Map(running.map((checkout) => [checkout.run?.pid, checkout]));
  return (listener) => {
    const seen = new Set<number>();
    let pid: number | undefined = listener.pid;
    while (pid !== undefined && !seen.has(pid)) {
      const owner = byPid.get(pid);
      if (owner) return owner;
      seen.add(pid);
      pid = parents.get(pid);
    }
    return undefined;
  };
}

export interface Listening {
  /** Servers of running projects that listen on the public port themselves. */
  projects: { owner: Checkout; listener: Listener }[];
  /** Everything else, our proxy included when `proxy` is true. */
  others: Listener[];
  /** Whether our proxy is what answers. Only asked when it may be one of the others. */
  proxy: boolean;
  /** Something answers, but lsof doesn't show it: usually another user's program. */
  unseen: boolean;
}

export async function whoListens(
  port: number,
  look: Look,
  lookAgain: (port: number) => Promise<Look>,
  isOurProxy: (port: number) => Promise<boolean>,
  isTaken: (port: number) => Promise<boolean>,
): Promise<Listening> {
  let found = sorted(port, look);
  const isEmpty = () => found.projects.length === 0 && found.others.length === 0;
  if (isEmpty()) {
    if (!(await isTaken(port))) return { ...found, proxy: false, unseen: false };
    // Maybe it only started after the first look.
    found = sorted(port, await lookAgain(port));
    if (isEmpty()) {
      const proxy = await isOurProxy(port);
      return { ...found, proxy, unseen: !proxy && (await isTaken(port)) };
    }
  }
  return { ...found, proxy: found.others.length > 0 && (await isOurProxy(port)), unseen: false };
}

function sorted(port: number, { listeners, ownerOf }: Look) {
  const projects: Listening["projects"] = [];
  const others: Listener[] = [];
  for (const listener of listeners) {
    if (listener.port !== port) continue;
    const owner = ownerOf(listener);
    if (owner) projects.push({ owner, listener });
    else others.push(listener);
  }
  return { projects, others };
}
