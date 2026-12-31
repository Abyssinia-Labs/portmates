/**
 * The contract between the parts of the program (docs/architecture.md). Each part
 * depends on the others only through what is declared here and on the functions they
 * export. A change here can affect every part.
 */

/** One app's usual port, and the private port its server really listens on. */
export interface PortMapping {
  /** "web", "admin", … from portmates.json; "web" when there is no config. */
  app: string;
  /** The port the app believes it is on, e.g. 3000. */
  publicPort: number;
  /** Stable across restarts, so open project windows stay valid. */
  privatePort: number;
}

/** A second command that a project needs beside its own, such as `bun run dev:convex`. */
export interface Extra {
  /** The package.json script it runs, "dev:convex". Unique within a project. */
  name: string;
  command: string[];
}

/** What to type to start a project, and in which folder. */
export interface StartCommand {
  /** As given to `portmates run`, so "{3000}" is still in it. Can hold anything a person typed. */
  command: string[];
  cwd: string;
  /** Started and stopped with it, in the checkout's folder. Only in the background. */
  extras?: Extra[];
}

/** What a person chose to start for a project. It goes before how it was started last. */
export interface Setup {
  /** Missing: as it was started last. */
  start?: { command: string[]; cwd: string };
  extras: Extra[];
}

/** An extra of the current run. Written by the runner. */
export interface ExtraRun {
  name: string;
  /** It ended while the project went on. failed: with an error. */
  state: "running" | "ended" | "failed";
}

/**
 * That a project is being stopped to start again, or was. It says so for as long as it could be
 * true: src/restart.ts knows when that is over.
 */
export interface Restart {
  id: string;
  /** The process that does it: whoever was asked, or the `portmates run` in a terminal itself. */
  pid: number;
  /** When it was asked for, as Date.now(). */
  at: number;
  /** What starts again, and whether in the background. */
  start: StartCommand;
  background: boolean;
  /** It was stopped, but its command never started again. The reason is in its output. */
  refused?: true;
}

/** How a project was started last. Written by the registry when a run is recorded. */
export interface LastRun extends StartCommand {
  startedAt: number;
  /** Missing while it runs, and when Portmates itself was cut off. */
  endedAt?: number;
  background: boolean;
  /** A background run ended by itself with an error, and wasn't stopped by anyone. */
  failed: boolean;
  /**
   * `portmates resume` starts it again: it was stopped together with all others, or
   * something other than a person's stop or Ctrl-C ended it, such as a restart of the Mac.
   */
  resume?: boolean;
  /** Portmates stopped it, because nobody had used it for a while. */
  idle?: boolean;
  /** After how many hours without use that was. Missing when it isn't known. */
  idleHours?: number;
}

/** The packages that a worktree's run installs before its command starts. */
export interface RunInstall {
  command: string[];
  /** The folder with the lockfile. */
  dir: string;
  startedAt: number;
  /** Missing while it goes on. Then the run hasn't started its own command yet. */
  endedAt?: number;
  /** What starts after it. */
  next: StartCommand;
  /** Another project of the same worktree installs there now, and this one waits for that. */
  waits?: true;
}

/** What Portmates installed in a worktree last. What a person installed isn't recorded. */
export interface Installed {
  /** The folder with the lockfile. */
  dir: string;
  at: number;
  /** The hash of the lockfile that it went by. Missing: it didn't get to its end. */
  lockfile?: string;
  /** What it left there, to notice a later install by somebody else. Missing: it was cut off. */
  folder?: InstalledFolder;
}

export interface InstalledFolder {
  /** Which node_modules this is, and when a package manager last wrote its own notes there. */
  id: string;
  /** When something was last added to node_modules itself, or taken out. */
  changedAt: number;
}

/** One folder on disk: a repository, or one of its git worktrees. */
export interface Checkout {
  /** A single DNS label, unique in the registry: "shop", "shop-fix-login". */
  name: string;
  /** Absolute, symlinks resolved. */
  dir: string;
  /**
   * Only for a linked git worktree: the folder of its repository's main checkout, or
   * the shared git folder when that is bare. Kept, because a folder that is gone can't say.
   */
  mainDir?: string;
  /** Never empty; the first entry is the main app. */
  ports: PortMapping[];
  /** When it was registered. Missing for one from before Portmates kept this. */
  registeredAt?: number;
  /** The `portmates run` process, or null. The pid may be dead: use isRunning. startedAt is Date.now(). */
  run: {
    pid: number;
    startedAt: number;
    start?: StartCommand;
    background?: boolean;
    extras?: ExtraRun[];
    /** Somebody asked Portmates to stop it: only this one, or all of them. "idle": nobody used it. */
    stop?: StopReason;
    /** When somebody last used it, to within a few minutes. Missing until then. */
    usedAt?: number;
    /**
     * It doesn't answer on one of its ports, but its own programs answer HTTP on
     * these, so portmates.json may name the wrong one. Missing or empty otherwise.
     */
    elsewhere?: number[];
    /** It runs in a terminal, and starts itself again there when it is asked to. */
    canRestart?: true;
    /** The id of the restart that it came from. */
    restart?: string;
    /** Only in a worktree whose packages Portmates installs, or has installed, for this run. */
    install?: RunInstall;
  } | null;
  /** The last restart. It stays until the next run that doesn't come from it. */
  restart?: Restart;
  /** Missing until a person chose something. Never copied to other worktrees. */
  setup?: Setup;
  /**
   * The package.json script that this main checkout's worktrees start with, chosen with
   * `portmates setup --worktrees`. Not in `setup`, which an older Portmates writes anew.
   */
  worktreeScript?: string;
  /**
   * This main checkout's worktrees install their packages when they start, chosen with
   * `portmates setup --install-in-worktrees`.
   */
  installInWorktrees?: true;
  /** This main checkout's finished worktrees are cleaned up once a day: see clean-up/. */
  cleanUp?: true;
  /** Only of a worktree. */
  installed?: Installed;
  /** Chosen with `portmates setup --port`. Counts while no portmates.json names its ports: see portsOf. */
  chosenPort?: number;
  /** Missing for a project that hasn't run since Portmates began to keep this. */
  lastRun?: LastRun;
  /** Never stopped for not being used. */
  keepOn?: true;
  /** Started when the person logs in to the Mac. It then stays on too: see staysOn. */
  autostart?: true;
}

export type StopReason = "one" | "all" | "idle";

/** Requests to plain localhost on this public port go to this project, by `portmates use`. */
export interface PlainLocalhost {
  port: number;
  name: string;
}

export interface RegistryState {
  version: 1;
  checkouts: Checkout[];
  /** Who has plain localhost, at most one per port, the latest choice last. Missing: nobody. */
  plainLocalhost?: PlainLocalhost[];
  /**
   * The project of that latest choice, for Portmates 0.2.0 and before, which knew only one.
   * Only the registry uses it (docs/architecture.md, "Plain localhost").
   */
  defaultName: string | null;
  /** After how many unused hours a background run is stopped. 0: never. Missing: IDLE_HOURS. */
  idleHours?: number;
  /**
   * When a person last stopped a project, or asked for its ports afterwards. The proxy keeps
   * no ports for what ended before that, once nothing runs.
   */
  portsReleasedAt?: number;
}

export const IDLE_HOURS = 4;

/** Never stopped for not being used: chosen, or because it starts at login. */
export const staysOn = ({ keepOn, autostart }: Pick<Checkout, "keepOn" | "autostart">): boolean =>
  keepOn === true || autostart === true;

/** How a run ended, as far as the runner can tell. */
export interface Ending {
  failed?: boolean;
  /** By a signal that no Ctrl-C explains. Whether somebody asked for it is in `run.stop`. */
  interrupted?: boolean;
}

export interface Registry {
  /** Always the current file; a missing file is an empty registry. */
  read(): Promise<RegistryState>;
  /** The checkout containing `dir`, registered (with ports) if new. */
  ensure(dir: string): Promise<Checkout>;
  /** A run with `start` also becomes `lastRun`. `ending` goes with null, see LastRun. */
  setRun(name: string, run: Checkout["run"], ending?: Ending): Promise<void>;
  /** Notes that a run is about to be stopped, if it is still that run. */
  noteStop(name: string, pid: number, stop: StopReason): Promise<void>;
  /** Notes what became of an extra, if it is still that run. */
  noteExtra(name: string, pid: number, extra: ExtraRun): Promise<void>;
  /** Changes only what is given, if it is still that run. */
  noteRun(
    name: string,
    pid: number,
    noted: { usedAt?: number; elsewhere?: number[] },
  ): Promise<void>;
  /** Notes a restart, or with null that there is none. `decide` may throw, and then nothing changes. */
  setRestart(name: string, decide: (checkout: Checkout) => Restart | null): Promise<void>;
  setSetup(name: string, setup: Setup): Promise<void>;
  /** What the worktrees of this main checkout start with. Null: as it is started itself. */
  setWorktreeScript(name: string, script: string | null): Promise<void>;
  /** Whether the worktrees of this main checkout install their packages when they start. */
  setInstallInWorktrees(name: string, install: boolean): Promise<void>;
  /** Whether the finished worktrees of this main checkout are cleaned up once a day. */
  setCleanUp(name: string, cleanUp: boolean): Promise<void>;
  /**
   * Notes that this run is about to install packages. False when another project's run is
   * doing that in the same folder: this one then has to wait, and ask again.
   */
  noteInstalling(
    name: string,
    pid: number,
    install: RunInstall,
    background: boolean,
  ): Promise<boolean>;
  /** How that ended. `isReady`: the project's command can start. Without `installed`: it only waited. */
  noteInstalled(
    name: string,
    pid: number,
    how: { isReady: boolean; installed?: Installed },
  ): Promise<void>;
  /** Null: back to how it is without a choice. A running project keeps its ports until its next run. */
  setPort(name: string, port: number | null): Promise<void>;
  setKeepOn(name: string, keepOn: boolean): Promise<void>;
  setAutostart(name: string, autostart: boolean): Promise<void>;
  /** Null: back to IDLE_HOURS. */
  setIdleHours(hours: number | null): Promise<void>;
  /**
   * Gives a project plain localhost on every port it has. Null: gives it to nobody, on
   * `ports`, or on all when they are left out.
   */
  setDefault(name: string | null, ports?: number[]): Promise<void>;
  /** The proxy gives back the ports that it keeps for projects which nobody used. */
  releasePorts(): Promise<void>;
  remove(name: string): Promise<void>;
}

/** A socket in LISTEN state on this machine. */
export interface Listener {
  pid: number;
  command: string;
  /** "127.0.0.1", "::1", or "*" for every interface. */
  address: string;
  port: number;
}

/** A running program, with what is needed to recognise it again before stopping it. */
export interface Program {
  pid: number;
  /** As in Listener. Can hold any character. */
  command: string;
  /** Its working folder, or null when it can't be read. */
  dir: string | null;
  /** When the process began, in ms. With the pid this tells it from a later process. */
  startedAt: number;
}

/**
 * What a project is doing. "silent": running for a while, but not answering on
 * every port. "installing": its packages, before its command starts. "failed": stopped, and its last run was a background one that failed.
 */
export type ProjectState = "installing" | "ready" | "starting" | "silent" | "stopped" | "failed";

/** A running project's own programs answer on other ports than it should. */
export interface WrongPort {
  /** The usual ports of its apps that don't answer. */
  expected: number[];
  /** Where they answer instead, likeliest first. */
  found: number[];
  /**
   * The port that it usually has instead of `found`, where that is known: it found that one
   * taken by another project's address, and moved on to the next.
   */
  usual?: number;
  /** The portmates.json that puts it right, there already or not, and all that belongs in it. */
  file: string;
  config: string;
  /** That file is the main checkout's, which its worktrees use too. */
  shared: boolean;
  /** Which port belongs to which app can't be told. */
  isGuess: boolean;
  /**
   * What `portmates setup <name> --port <port>` can put right instead of the file. Missing
   * when a portmates.json names the ports, or when there are several apps. `isMain`: the
   * name is the main checkout's, whose port this worktree follows.
   */
  choose?: { name: string; port: number; isMain: boolean };
  /** That port was set since the project started, so all it needs is a new start. */
  isSet?: true;
}

/** What a running project uses, with everything it started. */
export interface Usage {
  /** In bytes, as Activity Monitor counts it, or as near to that as can be had. */
  memory: number;
  /** In percent of one core, so it can be over 100. Null until it was measured twice. */
  cpu: number | null;
}

/** What was chosen for the worktrees of a main checkout, as it counts in one of them. */
export interface WorktreeChoice {
  /** The script's name. */
  script: string;
  /** The main checkout's name. */
  main: string;
  /** This worktree's package.json has no such script, so Portmates starts nothing there. */
  isMissing?: true;
}

export interface ProjectStatus {
  checkout: Checkout;
  state: ProjectState;
  /** For one that isn't running: how to start it. Missing when there is nothing to go by. */
  start?: StartCommand & {
    /** Nobody ran exactly this here before, nor chose it, so ask first. */
    guessed: boolean;
    /**
     * Where the command comes from. "worktrees": chosen for all worktrees of its main
     * checkout. "main": how the main checkout is started.
     */
    from: "setup" | "worktrees" | "last" | "main" | "package";
  };
  /** Only for a worktree without a choice of its own. With `isMissing` there is no `start`. */
  worktreeChoice?: WorktreeChoice;
  /** A main checkout in git, so it has worktrees or could have them. */
  isMain?: true;
  /** The branch checked out there. Missing outside git, when detached, or when the folder is gone. */
  branch?: string;
  /** Its folder isn't there any more, so it can only be forgotten. */
  gone?: boolean;
  /** Whether there is output of a background run to read. */
  hasOutput?: boolean;
  /** It is being stopped and started again, since then. Its state is "starting" meanwhile. */
  restartingSince?: number;
  /** Only of a running one. Missing until it was measured, or when it can't be. */
  usage?: Usage;
  /** Only while it doesn't answer where it should. */
  wrongPort?: WrongPort;
  /**
   * Since when nobody has used it, by the count that decides when it is stopped, which
   * leaves out the hours in which the Mac slept. Missing until that is a while.
   */
  unusedSince?: number;
}

/** Who has a public port. */
export type PortHolder =
  | { kind: "nobody" }
  | { kind: "proxy" }
  /** A project's own server that Portmates couldn't move. */
  | { kind: "project"; name: string }
  /**
   * Started outside Portmates. `name` is its project's name, or else its command.
   * `project`: the registered project whose folder it runs in, if there is one.
   */
  | { kind: "program"; name: string; program: Program; project?: string }
  /** Something answers there, but macOS doesn't say what: usually another user's program. */
  | { kind: "unknown" };

export interface PortStatus {
  port: number;
  holder: PortHolder;
}

/** Everything the dashboard shows, read at one moment. */
export interface Status {
  /** Running ones first, longest running first; then the others, last used first, then by name. */
  projects: ProjectStatus[];
  /** By number: each public port of a registered project, or 3000 when there are none. */
  ports: PortStatus[];
  /** As in RegistryState. The project may not be running. */
  plainLocalhost?: PlainLocalhost[];
  /** What `portmates resume` would start now, by name. Empty while something runs. */
  resume?: string[];
  /** After how many hours without use a background run is stopped. 0: that isn't done. */
  idleHours?: number;
}

/** A failure with a message written for the person at the terminal. */
export class PortmatesError extends Error {
  override name = "PortmatesError";
}
