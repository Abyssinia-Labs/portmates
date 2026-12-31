import { type ChildProcess, spawn } from "node:child_process";
import { constants, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Checkout, Ending, PortMapping, Registry, RegistryState } from "../../src/types.ts";
import { render } from "./screen.ts";

export const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

/** The real one is another part's work; this one lives in memory. */
export class FakeRegistry implements Registry {
  readonly #state: RegistryState;

  constructor(checkouts: Checkout[]) {
    this.#state = { version: 1, checkouts, defaultName: null };
  }

  async read(): Promise<RegistryState> {
    return structuredClone(this.#state);
  }

  async ensure(dir: string): Promise<Checkout> {
    const checkout = this.#state.checkouts.find((known) => known.dir === dir);
    if (!checkout) throw new Error(`The fake registry has no checkout for ${dir}`);
    return structuredClone(checkout);
  }

  async setRun(name: string, run: Checkout["run"], _ending?: Ending): Promise<void> {
    for (const checkout of this.#state.checkouts) if (checkout.name === name) checkout.run = run;
  }

  async noteStop(): Promise<void> {}
  async noteExtra(): Promise<void> {}
  async setRestart(): Promise<void> {}
  async setSetup(): Promise<void> {}
  async setWorktreeScript(): Promise<void> {}
  async setInstallInWorktrees(): Promise<void> {}
  async setCleanUp(): Promise<void> {}
  async noteInstalling(): Promise<boolean> {
    return true;
  }
  async noteInstalled(): Promise<void> {}
  async setPort(): Promise<void> {}
  async noteRun(): Promise<void> {}
  async setKeepOn(): Promise<void> {}
  async setAutostart(): Promise<void> {}
  async setIdleHours(): Promise<void> {}
  async releasePorts(): Promise<void> {}

  async setDefault(name: string | null): Promise<void> {
    this.#state.defaultName = name;
  }

  async remove(name: string): Promise<void> {
    this.#state.checkouts = this.#state.checkouts.filter((checkout) => checkout.name !== name);
  }
}

const canListen = (port: number, host?: string): Promise<boolean> =>
  new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });

/**
 * Whether this process now has the port to itself. Test files run at the same time, also
 * those of several copies of the suite: the lock is macOS's O_EXLOCK, so it ends with the
 * process, however that ends. What isn't a test takes no lock, hence the second look. On
 * macOS every interface at once works although a program has the port on one of them.
 */
async function reserve(port: number): Promise<boolean> {
  const locks = join(tmpdir(), "portmates-test-ports");
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | 0x20;
  try {
    openSync(join(locks, String(port)), flags, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    return false;
  }
  return (await canListen(port)) && (await canListen(port, "127.0.0.1"));
}

/**
 * A port nothing uses, below the range the system picks from and away from the
 * ports real projects on this machine use (3000 and up, 42000-42999).
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    if (await reserve(port)) return port;
  }
}

/**
 * The registry accepts only 42000-42999. Real projects start at its beginning, test/e2e at
 * 42500.
 */
export async function privateRangePort(): Promise<number> {
  for (let port = 42_200; port < 42_500; port++) if (await reserve(port)) return port;
  throw new Error("Every private port for tests is in use");
}

export async function mapping(app = "web", publicPort?: number): Promise<PortMapping> {
  return { app, publicPort: publicPort ?? (await freePort()), privatePort: await freePort() };
}

/** A folder with these files, removed after the test. Its path has a space in it. */
export async function folder(t: TestContext, files: Record<string, string> = {}): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "portmates test ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
  return dir;
}

/** Waits for a condition; the time limit only decides when a broken test gives up. */
export async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  patience = 20_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + patience;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Gave up waiting for ${what}`);
    await delay(15);
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const fetchText = async (port: number, host = "127.0.0.1"): Promise<string | null> => {
  try {
    const url = `http://${host}:${port}/`;
    return await (await fetch(url, { headers: { connection: "close" } })).text();
  } catch {
    return null;
  }
};

export interface Project {
  child: ChildProcess;
  stdout: string;
  stderr: string;
  runs: Checkout["run"][];
  /** Each note about other ports the project listens on. */
  elsewhere: number[][];
  /** What the run was cleared with. */
  ending: Ending;
  hasRead: boolean;
  /** The exit code runProject gave, or the message of the error it threw. */
  result: Promise<{ code?: number; error?: string }>;
  /** Everything it wrote has arrived. */
  closed: Promise<unknown>;
  /** Numbers the project printed as "<label> <number>". */
  number(label: string): Promise<number>;
}

export interface RunSettings {
  cwd: string;
  ports: PortMapping[];
  command: string[];
  name?: string;
  /** Another copy of runner.ts, such as the built one. */
  runner?: string;
  /** What the registry already says about this checkout. */
  recorded?: Checkout["run"];
  /** Uses src/registry.ts, and waits for a message once it has read the registry. */
  realRegistry?: boolean;
  /** It gets a SIGTERM when its run is recorded, before the command starts. */
  stopAtOnce?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Leads its own process group, as when typed in a terminal. */
  detached?: boolean;
}

/**
 * Where a run keeps its copy of the hook, never the person's own. Call `remove` once the run
 * has ended. The space is there because a home folder can have one.
 */
function runHome(): { home: string; remove(): void } {
  if (process.env.PORTMATES_HOME) return { home: process.env.PORTMATES_HOME, remove() {} };
  const home = mkdtempSync(join(tmpdir(), "portmates home "));
  return { home, remove: () => rmSync(home, { recursive: true, force: true }) };
}

/** Calls runProject in a process of its own, since it reacts to signals and shares its terminal. */
export function run(t: TestContext, settings: RunSettings): Project {
  const checkout: Checkout = {
    name: settings.name ?? "bakery",
    dir: settings.cwd,
    ports: settings.ports,
    run: settings.recorded ?? null,
  };
  const { cwd, command, runner, realRegistry, stopAtOnce } = settings;
  const input = JSON.stringify({ checkout, cwd, command, runner, realRegistry, stopAtOnce });
  const { home, remove } = runHome();
  const child = spawn(process.execPath, [fixture("run.ts"), input], {
    env: { ...process.env, PORTMATES_HOME: home, ...settings.env },
    stdio: ["pipe", "pipe", "pipe", "ipc"],
    detached: settings.detached ?? false,
  });
  const project: Project = {
    child,
    stdout: "",
    stderr: "",
    runs: [],
    elsewhere: [],
    ending: {},
    hasRead: false,
    closed: new Promise((resolve) => child.once("close", resolve)),
    result: new Promise((resolve) => {
      type Message = {
        runs: Checkout["run"][];
        elsewhere: number[][];
        ending: Ending;
        read?: true;
        code?: number;
        error?: string;
      };
      child.on("message", (message: Message) => {
        project.runs = message.runs;
        project.elsewhere = message.elsewhere;
        project.ending = message.ending;
        project.hasRead ||= message.read ?? false;
        if ("code" in message || "error" in message) resolve(message);
      });
      // After its last message.
      child.once("close", () => resolve({ error: "It ended without a result." }));
    }),
    number: (label) =>
      until(`"${label}" from the project (it wrote: ${project.stderr})`, () => {
        const found = new RegExp(`^${label} (\\d+)`, "m").exec(project.stdout);
        return found && Number(found[1]);
      }),
  };
  child.stdout?.on("data", (data) => {
    project.stdout += data;
  });
  child.stderr?.on("data", (data) => {
    project.stderr += data;
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      child.kill("SIGINT");
      child.kill("SIGHUP");
      await closed;
    }
    remove();
  });
  return project;
}

export interface Terminal {
  /** Everything written so far, as the terminal received it. */
  output: string;
  /** What a person sees of it, with what scrolled off the top. */
  screen(): string;
  type(text: string): void;
  /** Sends Ctrl-C and waits; run.ts then writes the exit code as "code <n>". */
  interrupt(): Promise<void>;
}

/** Like run, in a terminal of 24 lines by 80 columns. */
export function runInTerminal(
  t: TestContext,
  { cwd, ports, command }: Pick<RunSettings, "cwd" | "ports" | "command">,
): Terminal {
  const checkout: Checkout = { name: "bakery", dir: cwd, ports, run: null };
  // script(1) runs the command in a new terminal and passes on what we type. It
  // can't read from the socket Node calls a pipe, so cat hands it a real one.
  const { home, remove } = runHome();
  const args = [
    "-c",
    `cat | /usr/bin/script -q /dev/null /bin/sh -c 'stty rows 24 cols 80; exec "$@"' sh "$@"`,
    "sh",
    process.execPath,
    "--no-warnings",
    fixture("run.ts"),
    JSON.stringify({ checkout, cwd, command }),
  ];
  const child = spawn("/bin/sh", args, { env: { ...process.env, PORTMATES_HOME: home } });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  const terminal: Terminal = {
    output: "",
    screen: () => render(terminal.output).join("\n"),
    type: (text) => child.stdin.write(text),
    async interrupt() {
      terminal.type("\u0003");
      await until("the exit code", () => /^code \d+/m.test(terminal.output));
      child.stdin.end();
      await ended;
    },
  };
  child.stdout.setEncoding("utf8").on("data", (data) => {
    terminal.output += data;
  });
  t.after(async () => {
    if (child.exitCode === null) {
      // Three times is "right now", also for a project that ignores it.
      terminal.type("\u0003\u0003\u0003");
      child.stdin.end();
      await ended;
    }
    remove();
  });
  return terminal;
}
