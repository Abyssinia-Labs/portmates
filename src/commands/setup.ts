import { findProject, isPublicPort, PRIVATE_PORTS, portsOf } from "../config.ts";
import { strangePorts } from "../elsewhere.ts";
import { findMain, findStart, readScripts, type Script } from "../status.ts";
import { type Checkout, type Extra, PortmatesError, type Setup } from "../types.ts";
import { asTyped, type Context, joined, printable, UsageError } from "./context.ts";
import { findKnown } from "./start.ts";

export interface Choice {
  /** Names of package.json scripts. */
  start: string | undefined;
  extras: string[];
  /** Back to how it is without a choice of what starts. */
  none: boolean;
  /** As typed: a port, or "none" to go back. A choice of its own, which the others leave alone. */
  ports: string[];
}

/** Shows what starts for a project and its port, or chooses them. What is given replaces an earlier choice. */
export async function setup(
  context: Context,
  name: string | undefined,
  { start, extras, none, ports }: Choice,
): Promise<number> {
  const port = readPort(ports);
  const isChoosing = start !== undefined || extras.length > 0;
  if (none && isChoosing) throw new UsageError("Give --none, or --start and --with, not both.");

  let checkout = await findKnown(context, name);
  const { dir } = checkout ?? (await findProject(context.cwd));
  // All of it is checked before any of it is saved.
  const chosen = isChoosing ? choose(dir, await readScripts(dir), start, extras) : null;
  if (typeof port === "number") await refuseBesideFile(dir, port);
  if (chosen || typeof port === "number") checkout ??= await context.registry.ensure(context.cwd);
  if (checkout) {
    const { registry } = context;
    if (chosen || none) await registry.setSetup(checkout.name, chosen ?? { extras: [] });
    if (port !== undefined) await registry.setPort(checkout.name, port);
  }

  await show(context, name);
  if (!checkout) return 0;
  if (typeof port === "number") await sayWhoElse(context, checkout, port);
  const again = port === undefined ? null : await commandWithPort(context, checkout);
  if (again !== null) {
    context.out(
      "\nThe command that starts it still has another port in braces. Give it this one at the " +
        `next start:\n${again}`,
    );
  }
  if ((none || isChoosing || port !== undefined) && context.isRunning(checkout)) {
    context.out(
      `\n${checkout.name} is running, so this applies when it is started next. ` +
        `Stop it first, with: portmates stop ${checkout.name}`,
    );
  }
  return 0;
}

/** Undefined when none was given, null for "none". */
function readPort(typed: string[]): number | null | undefined {
  const [first, ...others] = typed;
  if (first === undefined) return undefined;
  if (others.length > 0) {
    throw new UsageError(
      "--port is for a project with one port. One with several needs a portmates.json in its " +
        'folder, such as: { "apps": { "web": { "port": 3000 }, "admin": { "port": 3001 } } }',
    );
  }
  if (first === "none") return null;
  const port = /^\d+$/.test(first) ? Number(first) : 0;
  if (isPublicPort(port)) return port;
  throw new UsageError(
    `--port takes a port from 1024 to 65535, but none from ${PRIVATE_PORTS.first} to ` +
      `${PRIVATE_PORTS.last}, which Portmates needs itself. "--port none" takes a choice back.`,
  );
}

/** A choice that doesn't count would only confuse. */
async function refuseBesideFile(dir: string, port: number): Promise<void> {
  const { apps, portsFile } = await findProject(dir);
  if (portsFile === undefined) return;
  // Asking for what is there already is no mistake.
  if (apps.length === 1 && apps[0]?.publicPort === port) return;
  const ports = apps.map(({ app, publicPort }) => `${publicPort} (${app})`);
  throw new PortmatesError(
    `The port wasn't changed, because ${printable(portsFile)} says ${joined(ports)}, and that ` +
      "file counts before a choice here. Change the port in it, or remove the file first.",
  );
}

/** Two projects on one port look like a mistake, and are what Portmates is for. */
async function sayWhoElse(context: Context, checkout: Checkout, port: number): Promise<void> {
  const { checkouts } = await context.registry.read();
  const top = ({ dir, mainDir }: Checkout) => mainDir ?? dir;
  const others = checkouts.filter(
    (other) =>
      top(other) !== top(checkout) && other.ports.some(({ publicPort }) => publicPort === port),
  );
  if (others.length === 0) return;
  const who =
    others.length > 3 ? `${others.length} others` : joined(others.map(({ name }) => name));
  context.out(
    `\nPort ${port} is also the port of ${who}. That is fine: they can run at the same time, ` +
      "each at its own address.",
  );
}

/**
 * What to type after a change of the port when the command that is known has the old one in
 * braces. Null when it is fine as it is.
 */
async function commandWithPort(context: Context, { name, dir }: Checkout): Promise<string | null> {
  const { checkouts } = await context.registry.read();
  const checkout = checkouts.find((other) => other.name === name);
  const start = checkout && (await findStart(checkout, checkouts));
  if (!start) return null;
  const { apps } = portsOf(await findProject(dir), checkouts);
  if (strangePorts(start.command, apps).length === 0) return null;
  const command = start.command.map((part) =>
    part.replace(/\{\d{4,5}\}/g, `{${apps[0]?.publicPort}}`),
  );
  return start.cwd === dir
    ? `portmates start ${name} -- ${asTyped(command)}`
    : `${asTyped(["cd", start.cwd])} && portmates start -- ${asTyped(command)}`;
}

/** Turns script names into what `setSetup` takes. Throws when one of them can't be chosen. */
export function choose(
  dir: string,
  scripts: Script[],
  start: string | undefined,
  extras: string[],
): Setup {
  if (scripts.length === 0) {
    throw new PortmatesError(
      `There is no package.json with scripts to choose from in ${printable(dir)}. ` +
        "Start the project once with `portmates run -- <command>`, and Portmates remembers that.",
    );
  }
  const find = (wanted: string): Script => {
    const script = scripts.find(({ name }) => name === wanted);
    if (script) return script;
    throw new PortmatesError(
      `package.json has no script called "${printable(wanted)}". ` +
        `There is ${joined(scripts.map(({ name }) => printable(name)))}.`,
    );
  };
  if (start !== undefined && extras.includes(start)) {
    throw new UsageError(
      `"${printable(start)}" can't be both the main command and one that starts with it.`,
    );
  }
  return {
    ...(start !== undefined && { start: { command: find(start).command, cwd: dir } }),
    extras: [...new Set(extras)].map(find).map(({ name, command }): Extra => ({ name, command })),
  };
}

const ORIGIN = {
  setup: "chosen",
  last: "as it was started last",
  main: "a guess, as the main checkout is started",
  package: "a guess from package.json",
};

const PORT_ORIGIN = {
  chosen: "chosen, --port none takes it back",
  main: "chosen for the main checkout",
  assumed: "taken for granted, --port <port> changes it",
};

async function show(context: Context, typed: string | undefined): Promise<void> {
  const { out } = context;
  const known = await findKnown(context, typed);
  const found = known ?? (await findProject(context.cwd));
  const { name, dir } = found;
  const { checkouts } = await context.registry.read();
  const [start, scripts, main, project] = await Promise.all([
    findStart(found, checkouts),
    readScripts(dir),
    findMain(dir, checkouts),
    // Its folder can be gone, or have a broken portmates.json. The rest is worth showing then.
    findProject(dir).catch(() => null),
  ]);

  out(`${name}, in ${printable(dir)}`);
  if (start) {
    const place = start.cwd === dir ? "" : `, in ${printable(start.cwd)}`;
    out(`  Starts     ${asTyped(start.command)}${place}  (${ORIGIN[start.from]})`);
  } else {
    out("  Starts     nothing yet: start it once with `portmates run -- <command>`");
  }
  const extras = known?.setup?.extras ?? [];
  const alongside = extras.map((extra) => `${printable(extra.name)}: ${asTyped(extra.command)}`);
  out(`  With it    ${alongside.join("\n             ") || "nothing"}`);
  if (project) out(`  Port       ${sayPorts(portsOf(project, checkouts), project, known)}`);
  if (scripts.length > 0) {
    out(`  Scripts    ${scripts.map((script) => printable(script.name)).join(", ")}`);
    // One that isn't registered yet has no name to be found by.
    const which = known ? `${name} ` : "";
    out(`\nChoose with \`portmates setup ${which}--start <script> --with <script>\`.`);
  }
  if (main) mentionMain(context, extras, main);
}

/** "3005  (chosen)", or "3000 (web) and 3001 (admin)  (from /code/shop/portmates.json)" */
function sayPorts(
  { apps, from }: ReturnType<typeof portsOf>,
  { portsFile = "" }: { portsFile?: string },
  known: Checkout | undefined,
): string {
  const ports = apps.map(({ app, publicPort }) =>
    apps.length === 1 ? String(publicPort) : `${publicPort} (${app})`,
  );
  if (from !== "file") return `${joined(ports)}  (${PORT_ORIGIN[from]})`;
  const unused = known?.chosenPort;
  const before = unused === undefined ? "" : `, which counts before ${unused}, chosen here`;
  return `${joined(ports)}  (from ${printable(portsFile)}${before})`;
}

/** Why a worktree doesn't get what starts beside its main checkout. */
function mentionMain(context: Context, own: Extra[], main: Checkout): void {
  const missing = (main.setup?.extras ?? []).filter(
    (extra) => !own.some((other) => other.name === extra.name),
  );
  if (missing.length === 0) return;
  const names = missing.map((extra) => printable(extra.name));
  context.out(
    `\nThe main checkout, ${main.name}, also starts ${joined(names)}. That doesn't start here by ` +
      "itself: something like `convex dev` sends this folder's code to the backend that the " +
      "folder is set up for, and two folders with the same one overwrite each other's. " +
      "If this folder has a backend of its own, add it with --with.",
  );
}
