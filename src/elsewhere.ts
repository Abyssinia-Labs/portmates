import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_FILE, exists, findGit, inMain, isObject, nearestConfig } from "./config.ts";
import type { Checkout, PortMapping, WrongPort } from "./types.ts";

/**
 * Says that a project answers on other ports than it should, and which
 * portmates.json would put that right. Several lines, without a line break at the
 * end; what to do with the project is left to whoever shows it. Never throws.
 *
 * `silent` are the project's apps that don't answer, `elsewhere` the ports on
 * which its own programs answer instead, likeliest first. Neither may be empty.
 */
export async function explainElsewhere(
  checkout: Pick<Checkout, "name" | "dir" | "ports">,
  silent: PortMapping[],
  elsewhere: number[],
): Promise<string> {
  const wrong = await findWrongPort(checkout, silent, elsewhere);
  const { expected, found, file, config, shared, isGuess } = wrong;
  return [
    `${checkout.name} doesn't answer on port ${either(expected)}, where Portmates expects it, ` +
      `but it does on ${listed(found)}.`,
    `If that is where it always runs, this has to be in ${printable(file)}` +
      `${shared ? " (the main checkout's, which its worktrees use too)" : ""}:`,
    config,
    ...(isGuess ? ["Check which port belongs to which app first: that is a guess."] : []),
  ].join("\n");
}

/** The same in parts, for showing it in another way. */
export async function findWrongPort(
  { dir, ports }: Pick<Checkout, "dir" | "ports">,
  silent: PortMapping[],
  elsewhere: number[],
): Promise<WrongPort> {
  const expected = silent.map(({ publicPort }) => publicPort);
  // In order, because nothing says which is which. Usually there is one of each.
  const found = new Map(
    silent.flatMap(({ app }, i) => {
      const port = elsewhere[i];
      return port === undefined ? [] : [[app, port] as const];
    }),
  );
  const { file, content, shared } = await configFor(dir);
  const config = JSON.stringify({ ...content, apps: withPorts(content, ports, found) }, null, 1);
  return {
    expected,
    found: elsewhere,
    file,
    // On one line, so that other output can't come in between. A line break in a
    // text is written as \n, so each real one is only there for the layout.
    config: config.replace(/\n\s*/g, " "),
    shared,
    isGuess: silent.length > 1 || elsewhere.length > 1,
  };
}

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
  ports: PortMapping[],
  found: Map<string, number>,
): Record<string, unknown> {
  const now = isObject(apps)
    ? Object.entries(apps)
    : ports.map(({ app, publicPort }) => [app, { port: publicPort }] as const);
  return Object.fromEntries(
    now.map(([app, value]) => [app, found.has(app) ? { port: found.get(app) } : value]),
  );
}

const listed = (ports: number[]): string => ports.join(", ").replace(/, (\d+)$/, " and $1");
export const either = (ports: number[]): string => ports.join(", ").replace(/, (\d+)$/, " or $1");

const printable = (text: string): string => text.replace(/\p{Cc}/gu, "?");
