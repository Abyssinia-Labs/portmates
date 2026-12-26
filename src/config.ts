import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type Checkout, PortmatesError } from "./types.ts";

export const CONFIG_FILE = "portmates.json";
export const PRIVATE_PORTS = { first: 42000, last: 42999 };
/** The proxy's own name: `portmates.localhost`. */
export const RESERVED_NAME = "portmates";

const MAX_LABEL = 63;

export interface AppConfig {
  app: string;
  publicPort: number;
}

/** What a folder belongs to, worked out from disk alone. */
export interface Project {
  /** The checkout's folder: absolute, symlinks resolved. */
  dir: string;
  /** The name it should have if nobody else has it. A valid DNS label. */
  name: string;
  /** As in Checkout: only for a linked worktree. */
  mainDir?: string;
  /** Only in a linked worktree: the same place as `dir` in the main checkout. */
  placeInMain?: string;
  /** Never empty; the first entry is the main app. Without `portsFile`, only a guess. */
  apps: AppConfig[];
  /** The portmates.json that names its ports, if one does. */
  portsFile?: string;
  /** Whether git or a portmates.json says so, rather than it being just some folder. */
  marked: boolean;
}

/** Finds the checkout that contains `dir` and reads its portmates.json. */
export async function findProject(dir: string): Promise<Project> {
  const start = await realFolder(dir);
  const git = await findGit(start);
  const top = git?.top ?? null;
  const configured = await nearestConfig(start, top, git?.mainDir ?? null);
  const root = configured?.dir ?? top ?? start;
  const config = configured && (await readConfig(configured.file));

  const base = config?.name ?? git?.repository ?? basename(root);
  const worktree = git?.mainDir === undefined ? "" : worktreeName(git, base);
  return {
    dir: root,
    name: toLabel(worktree ? `${base}-${worktree}` : base) || "project",
    ...(git?.mainDir !== undefined && {
      mainDir: git.mainDir,
      placeInMain: inMain(root, git.top, git.mainDir),
    }),
    apps: config?.apps ?? onlyApp(3000),
    ...(configured && config?.apps && { portsFile: configured.file }),
    marked: configured !== null || top !== null,
  };
}

/** The apps of a project of which only one port is known. */
const onlyApp = (publicPort: number): AppConfig[] => [{ app: "web", publicPort }];

export interface KnownPorts {
  /** Never empty; the first entry is the main app. */
  apps: AppConfig[];
  /**
   * Who says so: a portmates.json; a choice for this folder, or for the main checkout of
   * this worktree; or nobody, and then it is the usual port.
   */
  from: "file" | "chosen" | "main" | "assumed";
}

/**
 * The ports a project has at its next run. The file goes first: it can name several, and
 * whoever reads it in the project expects it to count. A worktree follows its main
 * checkout's choice, as it does for the file and for the start command.
 */
export function portsOf(
  { dir, placeInMain, apps, portsFile }: Project,
  checkouts: Checkout[],
): KnownPorts {
  if (portsFile !== undefined) return { apps, from: "file" };
  const chosenFor = (place?: string) =>
    checkouts.find((checkout) => checkout.dir === place)?.chosenPort;
  const own = chosenFor(dir);
  if (own !== undefined) return { apps: onlyApp(own), from: "chosen" };
  const main = chosenFor(placeInMain);
  return main === undefined ? { apps, from: "assumed" } : { apps: onlyApp(main), from: "main" };
}

/**
 * What tells a worktree from the others: its folder's name. Some tools name that
 * after the repository every time, and then a folder above it says which one it is.
 */
function worktreeName({ top, repository }: Git, base: string): string {
  const same = [toLabel(repository), toLabel(base)];
  for (const dir of upwards(top)) {
    const name = toLabel(basename(dir));
    if (name !== "" && !same.includes(name)) return name;
  }
  return toLabel(basename(top));
}

/** Lowercase letters, digits and inner dashes, at most 63 characters. May be empty. */
export function toLabel(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, MAX_LABEL)
    .replace(/-$/, "");
}

/** `name-2`, shortened where needed so that it is still one valid label. */
export function numbered(name: string, n: number): string {
  const suffix = `-${n}`;
  return name.slice(0, MAX_LABEL - suffix.length).replace(/-+$/, "") + suffix;
}

async function realFolder(dir: string): Promise<string> {
  try {
    const real = await realpath(dir);
    if ((await stat(real)).isDirectory()) return real;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  throw new PortmatesError(`There is no folder at ${dir}. Check the path and try again.`);
}

/** `dir` and the folders above it, nearest first, up to and including `last`. */
export function* upwards(dir: string, last: string | null = null): Generator<string> {
  for (let current = dir; ; current = dirname(current)) {
    yield current;
    if (current === last || current === dirname(current)) return;
  }
}

/**
 * The nearest portmates.json, and the folder it is for. A config above the
 * repository belongs to something else, so the search stops at `top`. Many people
 * don't commit theirs, so a worktree also gets what is in the same place in the
 * main checkout.
 */
export async function nearestConfig(
  start: string,
  top: string | null,
  mainDir: string | null,
): Promise<{ dir: string; file: string } | null> {
  for (const dir of upwards(start, top)) {
    const places = top === null || mainDir === null ? [dir] : [dir, inMain(dir, top, mainDir)];
    for (const place of places) {
      const file = join(place, CONFIG_FILE);
      if (await exists(file)) return { dir, file };
    }
  }
  return null;
}

/** The same place in the main checkout as `dir` is in the worktree at `top`. */
export const inMain = (dir: string, top: string, mainDir: string): string =>
  join(mainDir, relative(top, dir));

// Git's layout is read directly rather than by running `git`: it is a few small
// files, and a GIT_DIR set by a hook or a missing git can't change the answer.

/** The repository or worktree that a folder is in. */
export interface Git {
  /** Its top folder. */
  top: string;
  /** Where its own HEAD is. */
  gitDir: string;
  /** The folder name of the repository, also for its worktrees. */
  repository: string;
  /** As in Checkout: only for a linked worktree. */
  mainDir?: string;
}

/** `start` has to have its symlinks resolved. */
export async function findGit(start: string): Promise<Git | null> {
  for (const top of upwards(start)) {
    const gitDir = await gitDirOf(top);
    if (gitDir === null || !(await exists(join(gitDir, "HEAD")))) continue;
    const common = await commonDirOf(gitDir);
    if (common === null) return { top, gitDir, repository: basename(top) };
    const main = basename(common) === ".git" ? dirname(common) : common;
    return { top, gitDir, repository: repositoryName(common), mainDir: await resolved(main) };
  }
  return null;
}

/** The branch that is checked out, or null when it is detached. */
export async function readBranch({ gitDir }: Git): Promise<string | null> {
  const head = await readFile(join(gitDir, "HEAD"), "utf8");
  const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim();
  // Git's newer way to store branches leaves a file here that only says it isn't used.
  return branch === undefined || branch === ".invalid" ? null : branch;
}

/** `.git` is a folder in a main checkout, and a file naming one in worktrees and submodules. */
async function gitDirOf(dir: string): Promise<string | null> {
  const path = join(dir, ".git");
  try {
    if ((await stat(path)).isDirectory()) return path;
    const target = /^gitdir: (.+)$/m.exec(await readFile(path, "utf8"))?.[1];
    return target === undefined ? null : resolve(dir, target.trim());
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The git folder that worktrees share. Only linked worktrees have a file that names it. */
async function commonDirOf(gitDir: string): Promise<string | null> {
  try {
    return resolve(gitDir, (await readFile(join(gitDir, "commondir"), "utf8")).trim());
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The registry has real paths, so this must be one too. The main checkout may be gone. */
async function resolved(dir: string): Promise<string> {
  try {
    return await realpath(dir);
  } catch (error) {
    if (isMissing(error)) return dir;
    throw error;
  }
}

/** /code/shop/.git, /code/shop/.bare and /code/shop.git are all "shop". */
function repositoryName(commonDir: string): string {
  const own = basename(commonDir);
  return own.startsWith(".") ? basename(dirname(commonDir)) : own.replace(/\.git$/, "");
}

/** Null for what it doesn't say. */
async function readConfig(
  file: string,
): Promise<{ name: string | null; apps: AppConfig[] | null }> {
  const fail = (problem: string, fix: string): never => {
    throw new PortmatesError(`${file}: ${problem} ${fix}`);
  };

  let config: unknown;
  try {
    config = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return fail(`could not be read as JSON (${reason}).`, "Fix the file and try again.");
  }

  const example = 'Example: { "name": "shop", "apps": { "web": { "port": 3000 } } }';
  if (!isObject(config)) return fail("must be a JSON object.", example);
  for (const key of Object.keys(config)) {
    if (!["$schema", "name", "apps"].includes(key)) {
      fail(`"${key}" is not a setting.`, 'Only "name" and "apps" are. Remove it.');
    }
  }

  let name: string | null = null;
  if (config.name !== undefined) {
    if (typeof config.name !== "string" || toLabel(config.name) === "") {
      return fail(`"name" must be text with a letter or digit from a-z, 0-9.`, "Change it.");
    }
    if (toLabel(config.name) === RESERVED_NAME) {
      return fail(`the name "${RESERVED_NAME}" is reserved.`, "Choose another one.");
    }
    name = config.name;
  }

  if (config.apps === undefined) return { name, apps: null };
  if (!isObject(config.apps) || Object.keys(config.apps).length === 0) {
    return fail('"apps" must list at least one app.', example);
  }
  const apps: AppConfig[] = [];
  for (const [app, value] of Object.entries(config.apps)) {
    // Starting with a letter also keeps the file's order: JavaScript moves number-like keys first.
    if (!/^[a-z][a-z0-9_-]*$/i.test(app)) {
      fail(
        `"${app}" can't be an app's name.`,
        "Start with a letter, then use only letters, digits, - and _.",
      );
    }
    const port = isObject(value) ? value.port : undefined;
    if (!isObject(value) || !isPort(port)) {
      return fail(
        `app "${app}" needs a port from 1024 to 65535.`,
        `Example: "${app}": { "port": 3000 }`,
      );
    }
    const extra = Object.keys(value).find((key) => key !== "port");
    if (extra !== undefined) {
      fail(`"${extra}" is not a setting of app "${app}".`, 'Only "port" is. Remove it.');
    }
    if (isPrivatePort(port)) {
      fail(
        `app "${app}" uses port ${port}, which Portmates keeps for itself.`,
        `Choose one outside ${PRIVATE_PORTS.first}-${PRIVATE_PORTS.last}.`,
      );
    }
    const twin = apps.find((other) => other.publicPort === port);
    if (twin) {
      fail(`apps "${twin.app}" and "${app}" both use port ${port}.`, "Give each its own port.");
    }
    apps.push({ app, publicPort: port });
  }
  return { name, apps };
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;

export const isPrivatePort = (port: number): boolean =>
  port >= PRIVATE_PORTS.first && port <= PRIVATE_PORTS.last;

/** Whether portmates.json can name this port as an app's own. */
export const isPublicPort = (value: unknown): value is number =>
  isPort(value) && !isPrivatePort(value);

/** The path, or a folder on the way to it, isn't there. */
export const isMissing = (error: unknown): boolean =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
