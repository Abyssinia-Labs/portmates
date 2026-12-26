/** Finds the package manager that a global copy of Portmates belongs to, and how to ask it for another version. */
import { execFile } from "node:child_process";
import { access, constants, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { PortmatesError } from "../types.ts";
import { asTyped, printable } from "./context.ts";

/** One installed copy of Portmates, and what it runs with. */
export interface Copy {
  /** The package's folder, links resolved. */
  dir: string;
  /** The Node that runs it. */
  node: string;
  env: NodeJS.ProcessEnv;
}

export interface Manager {
  name: "npm" | "Bun" | "pnpm" | "Yarn";
  program: string;
  /** Not the person's folder, whose project may have settings of its own, such as another registry. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Prints what the registry says about the latest version, as JSON. */
  look: string[];
  /**
   * Only downloads. npm has no program in place while it downloads, and pnpm 10 leaves none
   * when a download fails. Bun and Yarn download everything before they replace anything.
   */
  fetch: ((spec: string) => string[]) | null;
  install: (spec: string) => string[];
  /** What it has to be allowed to change. */
  folders: string[];
  /** Where the package is after an update. pnpm gives each version a folder of its own. */
  locate(): Promise<string | null>;
}

export interface Result {
  code: number | null;
  out: string;
  err: string;
}

const LOOK_MS = 30_000;

/** What each needs to give up at once without a network. Some would go on trying for a minute. */
const NO_RETRIES = { npm_config_fetch_retries: "0", pnpm_config_fetch_retries: "0" };

/** Throws, saying what to run instead, unless it is certain what updates exactly this copy. */
export async function findManager(copy: Copy): Promise<Manager> {
  const { dir } = copy;
  if (basename(dirname(dir)) !== "node_modules") {
    throw new PortmatesError(
      `This Portmates runs from a project folder, ${printable(dir)}, so there is nothing to ` +
        "update. Get its newest code there, or install the released version with: " +
        "npm install -g portmates@latest",
    );
  }
  const manager =
    (await npmOf(copy)) ?? (await bunOf(copy)) ?? (await yarnOf(copy)) ?? (await pnpmOf(copy));
  if (manager) return manager;
  throw new PortmatesError(
    `It isn't clear how the Portmates in ${printable(dir)} was installed, so nothing was changed. ` +
      "Update it with what installed it, or install it anew with: npm install -g portmates@latest",
  );
}

/** For only looking, when it isn't known what installed this copy. */
export async function anyNpm(copy: Copy): Promise<Manager> {
  return npm(copy, dirname(dirname(copy.node)));
}

async function npmOf(copy: Copy): Promise<Manager | null> {
  const [, prefix] = /^(.+)\/lib\/node_modules\/portmates$/.exec(copy.dir) ?? [];
  if (prefix === undefined) return null;
  const manager = await npm(copy, prefix);
  if (await exists(join(prefix, "bin", "node"))) return manager;
  // Someone's own folder for global packages. Version managers have folders like this too, and
  // keep records of their own about them, so it has to be the one that npm is set up for.
  const { out } = await ask(manager, ["prefix", "--global"], LOOK_MS);
  return (await resolved(out.trim())) === prefix ? manager : null;
}

/** With several versions of Node, each has its own npm and its own global packages. */
async function npm({ dir, node, env }: Copy, prefix: string): Promise<Manager> {
  const beside = [prefix, dirname(dirname(node))].map((folder) => join(folder, "bin"));
  const program = await find("npm", [...beside, ...pathOf(env)]);
  return {
    name: "npm",
    program,
    cwd: "/",
    env: {
      ...env,
      // npm is started by the first `node` there is.
      PATH: [dirname(program), dirname(node), ...pathOf(env)].join(delimiter),
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    },
    look: ["view", "portmates@latest", "version", "engines", "--json"],
    fetch: (spec) => ["cache", "add", spec, "--prefer-online"],
    install: (spec) => ["install", "--global", "--prefix", prefix, spec],
    folders: [dirname(dir), dir],
    locate: async () => dir,
  };
}

async function bunOf({ dir, env }: Copy): Promise<Manager | null> {
  const global = dirname(dirname(dir));
  const [, root] = /^(.+)\/install\/global$/.exec(global) ?? [];
  const chosen = env.BUN_INSTALL_GLOBAL_DIR && (await resolved(env.BUN_INSTALL_GLOBAL_DIR));
  if (root === undefined && chosen !== global) return null;
  const own = root ?? env.BUN_INSTALL ?? join(env.HOME ?? homedir(), ".bun");
  return {
    name: "Bun",
    program: await find("bun", [join(own, "bin"), ...pathOf(env)]),
    // It only looks something up where there is a package.json.
    cwd: global,
    env: { ...env, BUN_INSTALL: own, BUN_INSTALL_GLOBAL_DIR: global },
    look: ["info", "portmates@latest", "--json"],
    fetch: null,
    // It keeps for a few minutes which versions there are.
    install: (spec) => ["add", "--global", "--no-cache", spec],
    folders: [dirname(dir), dir],
    locate: async () => dir,
  };
}

async function yarnOf({ dir, env }: Copy): Promise<Manager | null> {
  const global = dirname(dirname(dir));
  if (!/\/yarn\/(data\/)?global$/i.test(global)) return null;
  const program = await find("yarn", pathOf(env));
  const manager: Manager = {
    name: "Yarn",
    program,
    cwd: "/",
    env,
    look: ["info", "portmates", "--json"],
    fetch: null,
    install: (spec) => ["global", "add", spec, "--global-folder", global],
    folders: [dirname(dir), dir],
    locate: async () => dir,
  };
  const version = (await ask(manager, ["--version"], LOOK_MS)).out.trim();
  if (version.startsWith("1.")) return manager;
  throw new PortmatesError(
    `Portmates was installed with Yarn 1, but ${printable(program)} is ` +
      `${version ? `Yarn ${printable(version)}` : "another one"}, which has no global packages. ` +
      "Install Portmates anew with: npm install -g portmates@latest",
  );
}

async function pnpmOf({ dir, env }: Copy): Promise<Manager | null> {
  const isPnpm =
    /\/\.pnpm\/portmates@[^/]+\/node_modules\/portmates$/.test(dir) ||
    /\/links\/(@\/)?portmates\/[^/]+\/[^/]+\/node_modules\/portmates$/.test(dir) ||
    /\/global\/v?\d+\/(.+\/)?node_modules\/portmates$/.test(dir);
  if (!isPnpm) return null;
  const program = await find("pnpm", pathOf(env));
  const list = async () => {
    const { out } = await ask({ program, cwd: "/", env }, LIST, LOOK_MS);
    const [found] = (parsed(out) ?? []) as Global[];
    const path = found?.dependencies?.portmates?.path;
    return found && path ? { global: found.path, dir: await resolved(path) } : null;
  };
  // A project's own copy can be in the same store, and another pnpm has another global folder.
  const listed = await list();
  if (listed?.dir !== dir) return null;
  return {
    name: "pnpm",
    program,
    cwd: listed.global,
    env,
    look: ["view", "portmates@latest", "version", "engines", "--json"],
    fetch: (spec) => ["store", "add", spec],
    install: (spec) => ["add", "--global", spec],
    folders: [listed.global],
    locate: async () => (await list())?.dir ?? null,
  };
}

const LIST = ["list", "--global", "--json", "--depth", "0"];
interface Global {
  path: string;
  dependencies?: Record<string, { path?: string }>;
}

interface Answer {
  version?: unknown;
  engines?: { node?: unknown };
}

/** What the registry says about the latest version, or what the package manager said instead. */
export async function askLatest(
  manager: Manager,
): Promise<{ version: string; node: string | null } | { failure: Result }> {
  // Without a network npm gives what it has kept, as if that were still the latest.
  const cache = await mkdtemp(join(tmpdir(), "portmates-update-"));
  const env = { ...manager.env, ...NO_RETRIES, npm_config_cache: cache };
  const result = await ask({ ...manager, env }, manager.look, LOOK_MS);
  await rm(cache, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  // Yarn prints several, one in each line.
  for (const text of [result.out, ...result.out.split("\n")]) {
    const answer = parsed(text) as string | ({ data?: Answer } & Answer) | null;
    // npm prints a version alone when there is nothing else to say.
    const { version, engines }: Answer =
      typeof answer === "string" ? { version: answer } : (answer?.data ?? answer ?? {});
    // This goes into a command, so it must be nothing else than a version.
    if (result.code !== 0 || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(String(version))) continue;
    const [, node = null] = /^>=\s*(\d[\d.]*)$/.exec(String(engines?.node)) ?? [];
    return { version: String(version), node };
  }
  return { failure: result };
}

/** Runs the package manager, or another program. Resolves however it ends; code null: it took too long. */
export function ask(
  { program, cwd, env }: Pick<Manager, "program" | "cwd" | "env">,
  args: string[],
  timeout: number,
): Promise<Result> {
  return new Promise((resolve) => {
    const options = { cwd, env, timeout, maxBuffer: 16 * 1024 * 1024 };
    const child = execFile(program, args, options, (error, out, err) => {
      const code = child.exitCode ?? (error?.killed ? null : 1);
      resolve({ code, out, err: err || (error && !out ? error.message : "") });
    });
    child.stdin?.on("error", () => {}).end();
  });
}

/** The command for a person to run, which updates this same copy. */
export const byHand = (manager: Manager, version = "latest"): string =>
  asTyped([manager.program, ...manager.install(`portmates@${version}`)]);

const pathOf = (env: NodeJS.ProcessEnv): string[] =>
  (env.PATH ?? "").split(delimiter).filter((folder) => folder.startsWith("/"));

async function find(name: string, folders: string[]): Promise<string> {
  for (const folder of folders) {
    const program = join(folder, name);
    if (await exists(program, constants.X_OK)) return program;
  }
  throw new PortmatesError(
    `Portmates needs ${name} for this, and can't find it. Put ${name} on your PATH and try again.`,
  );
}

export async function exists(path: string, mode = constants.F_OK): Promise<boolean> {
  return access(path, mode).then(
    () => true,
    () => false,
  );
}

const resolved = (path: string): Promise<string | null> => realpath(path).catch(() => null);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
