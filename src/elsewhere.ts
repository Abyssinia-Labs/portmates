import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AppConfig,
  CONFIG_FILE,
  exists,
  findGit,
  findProject,
  inMain,
  isObject,
  isPublicPort,
  type KnownPorts,
  nearestConfig,
  PRIVATE_PORTS,
  portsOf,
} from "./config.ts";
import type { Checkout, PortMapping, WrongPort } from "./types.ts";

/**
 * Says that a project answers on other ports than it should, and the command or the
 * portmates.json that puts that right. Several lines, without a line break at the
 * end; what to do with the project is left to whoever shows it. Never throws.
 *
 * `silent` are the project's apps that don't answer, `elsewhere` the ports on
 * which its own programs answer instead, likeliest first. Neither may be empty.
 * `checkouts` is everything in the registry.
 */
export async function explainElsewhere(
  checkout: Pick<Checkout, "name" | "dir" | "ports">,
  silent: PortMapping[],
  elsewhere: number[],
  checkouts: Checkout[],
): Promise<string> {
  const wrong = await findWrongPort(checkout, silent, elsewhere, checkouts);
  const { expected, found, usual, file, config, shared, isGuess, choose, isSet } = wrong;
  const problem =
    `${checkout.name} doesn't answer on port ${either(expected)}, where Portmates expects it, ` +
    `but it does on ${listed(found)}.`;
  if (isSet) {
    return `${problem}\nPort ${usual ?? found[0]} was set for it by now, and counts from its next start.`;
  }
  if (choose) {
    const { name, port, isMain } = choose;
    return [
      problem,
      usual === undefined
        ? `If ${port} is where it always runs, choose that port${isMain ? FOR_MAIN : ""}:`
        : `${movedOn(usual)} Choose ${port}${isMain ? FOR_MAIN : ""}, which projects can share:`,
      choosing(name, port),
      ...(isGuess ? ["Check which of these is the app first: that is a guess."] : []),
      "If its server isn't a Node program, its start command has to take the port from " +
        `Portmates too: portmates start ${checkout.name} -- <command> --port {${port}}`,
    ].join("\n");
  }
  return [
    problem,
    `${usual === undefined ? "If that is where it always runs, this" : `${movedOn(usual)} This`} has to be in ${printable(file)}` +
      `${shared ? " (the main checkout's, which its worktrees use too)" : ""}:`,
    config,
    ...(isGuess ? ["Check which port belongs to which app first: that is a guess."] : []),
  ].join("\n");
}

/** The same in parts, for showing it in another way. */
export async function findWrongPort(
  { name, dir, ports }: Pick<Checkout, "name" | "dir" | "ports">,
  silent: PortMapping[],
  elsewhere: number[],
  checkouts: Checkout[],
): Promise<WrongPort> {
  const expected = silent.map(({ publicPort }) => publicPort);
  const others = checkouts.filter((one) => one.dir !== dir).flatMap((one) => one.ports);
  const taken = new Set(others.map(({ publicPort }) => publicPort));
  const [first] = elsewhere;
  const before = first === undefined ? undefined : movedFrom(first, taken);
  // It was told to use that one and still isn't there, so it means the port that it has.
  const usual = before !== undefined && !expected.includes(before) ? before : undefined;
  // In order, because nothing says which is which. Usually there is one of each.
  const found = new Map(
    silent.flatMap(({ app }, i) => {
      const port = i === 0 ? (usual ?? elsewhere[i]) : elsewhere[i];
      return port === undefined ? [] : [[app, port] as const];
    }),
  );
  const { file, content, shared } = await configFor(dir);
  const port = usual ?? first;
  // It was changed since the project started, and can't be read now.
  const choice = await whoseChoice(dir, checkouts).catch(() => null);
  const isSet = choice?.apps.some(({ publicPort }) => publicPort === port) === true;
  const canChoose = choice !== null && choice.from !== "file" && ports.length === 1 && !isSet;
  return {
    expected,
    found: elsewhere,
    ...(usual !== undefined && { usual }),
    file,
    config: onOneLine({ ...content, apps: withPorts(content, ports, found) }),
    shared,
    isGuess: silent.length > 1 || elsewhere.length > 1,
    ...(canChoose &&
      port !== undefined && {
        choose: { name: choice.name ?? name, port, isMain: choice.isMain },
      }),
    ...(isSet && { isSet }),
  };
}

/** Where servers listen that take the next port when theirs is in use: Vite and Astro. */
const MOVING_ON = [5173, 4173, 4321];

/**
 * The port that a server on `port` would have had, if other projects have it and all from
 * there on. Portmates holds those while any project runs, so a server finds them in use.
 */
function movedFrom(port: number, taken: ReadonlySet<number>): number | undefined {
  return MOVING_ON.find((usual) => {
    if (port <= usual || port > usual + 10) return false;
    return Array.from({ length: port - usual }, (_, i) => usual + i).every((one) => taken.has(one));
  });
}

const movedOn = (usual: number): string =>
  `Its usual port is probably ${usual}: another project has that one, so it took the next.`;

/**
 * So that other output can't come in between. A line break in a text is written as \n, so
 * each real one is only there for the layout.
 */
const onOneLine = (config: object): string =>
  JSON.stringify(config, null, 1).replace(/\n\s*/g, " ");

const FOR_MAIN = " for the main checkout, which its worktrees follow";

/** What to type to choose a project's port. Without a name, it is the current folder's. */
export const choosing = (name: string | null, port: number): string =>
  `portmates setup ${name === null ? "" : `${name} `}--port ${port}`;

/** Who a choice of the port for this folder has to be about, and what counts now. */
export interface Choice extends KnownPorts {
  /** Null when it isn't registered yet. */
  name: string | null;
  /** The main checkout, which this worktree follows. */
  isMain: boolean;
  /** The portmates.json that names the ports. No choice counts beside it. */
  file?: string;
}

export async function whoseChoice(dir: string, checkouts: Checkout[]): Promise<Choice> {
  const project = await findProject(dir);
  const ports = portsOf(project, checkouts);
  const named = (place?: string) => checkouts.find((one) => one.dir === place)?.name;
  // One that has a choice of its own no longer follows the main checkout.
  const main = ports.from === "chosen" ? undefined : named(project.placeInMain);
  return {
    ...ports,
    name: main ?? named(project.dir) ?? null,
    isMain: main !== undefined,
    ...(project.portsFile !== undefined && { file: project.portsFile }),
  };
}

/**
 * Ports in braces in a command that aren't the project's, where the braces can hardly mean
 * anything else: not in a pattern such as "[a-z]{1000}", nor in "${3000}".
 */
export function strangePorts(command: string[], ports: Pick<AppConfig, "publicPort">[]): number[] {
  const all = command.flatMap((part) => [
    ...part.matchAll(/(?<![\w$\\.\])}*+?])\{(\d{4,5})\}(?!\w)/g),
  ]);
  const own = ports.map(({ publicPort }) => publicPort);
  return [...new Set(all.map((match) => Number(match[1])))].filter((port) => !own.includes(port));
}

/**
 * Says what is wrong with `strange`, which strangePorts found in the command of the project
 * in `dir`, and what puts it right. Several lines, without a line break at the end.
 */
export async function explainStrangePorts(
  dir: string,
  command: string[],
  ports: AppConfig[],
  strange: number[],
  checkouts: Checkout[],
): Promise<string> {
  const { name, isMain, from, file } = await whoseChoice(dir, checkouts);
  const own = ports.map(({ publicPort }) => publicPort);
  const instead = `write ${either(own.map(inBraces))}`;
  const has = `Its command has ${listed(strange.map(inBraces))}, but`;
  const [port = 0] = strange;

  if (!strange.every(isPublicPort)) {
    const { first, last } = PRIVATE_PORTS;
    return (
      `${has} a project's own port is from 1024 to 65535 and not from ${first} to ${last}. ` +
      `In braces, ${instead} instead.`
    );
  }
  const usesOwn = own.some((one) => command.some((part) => part.includes(inBraces(one))));
  if (strange.length === 1 && !usesOwn && (ports.length === 1 || from === "file")) {
    if (from === "assumed") {
      return [
        `${has} Portmates takes port ${either(own)} for granted until another one is chosen. ` +
          `If ${port} is its port, choose that${isMain ? FOR_MAIN : ""}:`,
        choosing(name, port),
        `If it isn't, ${instead} in the command.`,
      ].join("\n");
    }
    const its = `its port is ${either(own)}`;
    if (from === "file") {
      return (
        `${has} ${its}, as ${printable(file ?? CONFIG_FILE)} says. So ${instead} in the command, ` +
        `or change the port in that file if ${port} is right.`
      );
    }
    return [
      `${has} ${its}, as chosen with \`portmates setup\`${isMain ? FOR_MAIN : ""}. ` +
        `So ${instead} in the command. If ${port} is its port after all, choose that:`,
      choosing(name, port),
    ].join("\n");
  }

  const { file: place, content } = await configFor(dir);
  const isNew = from === "assumed" && !usesOwn;
  const apps = withPorts(content, isNew ? [] : ports, new Map());
  for (const added of strange) {
    let app = "web";
    for (let n = 2; Object.hasOwn(apps, app); n++) app = `app${n}`;
    apps[app] = { port: added };
  }
  return [
    `${has} Portmates only knows port ${listed(own)}. A project with several ports needs a ` +
      `portmates.json that names them. This has to be in ${printable(place)}, with any names:`,
    onOneLine({ ...content, apps }),
  ].join("\n");
}

const inBraces = (port: number): string => `{${port}}`;

/** The portmates.json that counts for this folder, or the one to create. */
async function configFor(
  dir: string,
): Promise<{ file: string; content: Record<string, unknown>; shared: boolean }> {
  try {
    const git = await findGit(dir);
    const { top = null, mainDir = null } = git ?? {};
    const inMainOf = (file: string) => mainDir !== null && file.startsWith(join(mainDir, "/"));
    const isShared = (file: string) => inMainOf(file) && !file.startsWith(join(dir, "/"));

    const nearest = await nearestConfig(dir, top, mainDir);
    if (nearest) {
      const { file } = nearest;
      const content: unknown = JSON.parse(await readFile(file, "utf8"));
      return { file, content: isObject(content) ? content : {}, shared: isShared(file) };
    }
    // A bare repository has no main checkout to put it in.
    const hasMain = mainDir !== null && (await exists(join(mainDir, ".git")));
    const file = join(top && hasMain ? inMain(dir, top, mainDir) : dir, CONFIG_FILE);
    return { file, content: {}, shared: isShared(file) };
  } catch {
    // It was changed since the project started, and can't be read now.
    return { file: join(dir, CONFIG_FILE), content: {}, shared: false };
  }
}

/** The apps as that file has them, or else as the project runs, with the ports that were found. */
function withPorts(
  { apps }: Record<string, unknown>,
  ports: AppConfig[],
  found: Map<string, number>,
): Record<string, unknown> {
  const now = isObject(apps)
    ? Object.entries(apps)
    : ports.map(({ app, publicPort }) => [app, { port: publicPort }] as const);
  return Object.fromEntries(
    now.map(([app, value]) => [app, found.has(app) ? { port: found.get(app) } : value]),
  );
}

const listed = (ports: (number | string)[]): string =>
  ports.join(", ").replace(/, (\d+)$/, " and $1");
export const either = (ports: (number | string)[]): string =>
  ports.join(", ").replace(/, (\d+)$/, " or $1");

export const printable = (text: string): string => text.replace(/\p{Cc}/gu, "?");
