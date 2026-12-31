import { isOnFor } from "../clean-up/worktrees.ts";
import { findGit, findProject, isPublicPort, PRIVATE_PORTS, portsOf } from "../config.ts";
import { strangePorts } from "../elsewhere.ts";
import {
  type FoundStart,
  findMain,
  lookForStart,
  readScripts,
  type Script,
  type Start,
} from "../status.ts";
import { type Checkout, type Extra, PortmatesError, type Setup } from "../types.ts";
import { turnOffCleanUp, turnOnCleanUp } from "./clean-up.ts";
import { asTyped, type Context, joined, printable, UsageError } from "./context.ts";
import {
  describeCleanUp,
  describeInstall,
  readSwitch,
  refuseSwitch,
  sayCleanUpChoice,
  sayInstallChoice,
} from "./setup-switches.ts";
import { findKnown } from "./start.ts";

export interface Choice {
  /** Names of package.json scripts. */
  start: string | undefined;
  extras: string[];
  /** Back to how it is without a choice of what starts. */
  none: boolean;
  /** As typed: what the worktrees start with, or "none". The others leave it alone too. */
  worktrees: string[];
  /** As typed: a port, or "none" to go back. A choice of its own, which the others leave alone. */
  ports: string[];
  /** As typed: whether the worktrees install their packages, "on" or "off". Also on its own. */
  installs: string[];
  /** As typed: whether finished worktrees are cleaned up, "on" or "off". Also on its own. */
  cleanUps: string[];
}

/** Shows what starts for a project and in its worktrees, and its port, or chooses them. What is given replaces an earlier choice. */
export async function setup(
  context: Context,
  name: string | undefined,
  { start, extras, none, worktrees, ports, installs, cleanUps }: Choice,
): Promise<number> {
  const port = readPort(ports);
  const script = readWorktrees(worktrees);
  const install = readSwitch("--install-in-worktrees", installs);
  const cleans = readSwitch("--clean-up", cleanUps);
  const isChoosing = start !== undefined || extras.length > 0;
  if (none && isChoosing) throw new UsageError("Give --none, or --start and --with, not both.");

  let checkout = await findKnown(context, name);
  const { dir } = checkout ?? (await findProject(context.cwd));
  // All of it is checked before any of it is saved.
  const chosen = isChoosing ? choose(dir, await readScripts(dir), start, extras) : null;
  if (script !== undefined) await refuseForWorktrees(context, dir, script);
  if (install !== undefined) await refuseSwitch(context, dir, "--install-in-worktrees", install);
  if (cleans !== undefined) await refuseSwitch(context, dir, "--clean-up", cleans);
  if (typeof port === "number") await refuseBesideFile(dir, port);
  if (chosen || typeof script === "string" || typeof port === "number" || install || cleans) {
    checkout ??= await context.registry.ensure(context.cwd);
  }
  const problems: string[] = [];
  if (checkout) {
    const { registry } = context;
    if (chosen || none) await registry.setSetup(checkout.name, chosen ?? { extras: [] });
    if (script !== undefined) await registry.setWorktreeScript(checkout.name, script);
    if (port !== undefined) await registry.setPort(checkout.name, port);
    if (install !== undefined) await registry.setInstallInWorktrees(checkout.name, install);
    if (cleans) problems.push(...(await turnOnCleanUp(context, checkout.name)));
    else if (cleans === false) await turnOffCleanUp(context, checkout);
  }

  const isOnlySwitch = !isChoosing && !none && script === undefined && port === undefined;
  if ((install === undefined && cleans === undefined) || !isOnlySwitch) await show(context, name);
  else {
    const which = checkout ?? (await findProject(dir));
    if (install !== undefined) await sayInstallChoice(context, which, install);
    if (cleans !== undefined) sayCleanUpChoice(context, which, cleans);
  }
  for (const problem of problems) context.err(problem);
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
  if (script !== undefined || install) await sayWhichRun(context, checkout);
  return 0;
}

/** Undefined when none was given, null for "none". */
function readWorktrees(typed: string[]): string | null | undefined {
  const [first, ...others] = typed;
  if (others.length > 0) {
    throw new UsageError(
      "--worktrees takes one script. Nothing starts alongside in a worktree by itself.",
    );
  }
  return first === "none" ? null : first;
}

/** Throws where it can't be chosen what worktrees start with, or not this script. */
async function refuseForWorktrees(
  context: Context,
  dir: string,
  script: string | null,
): Promise<void> {
  const { name, placeInMain } = await findProject(dir);
  if (placeInMain !== undefined) {
    const { checkouts } = await context.registry.read();
    const main = checkouts.find((checkout) => checkout.dir === placeInMain)?.name;
    const own = checkouts.find((checkout) => checkout.dir === dir)?.name;
    const there = main === undefined ? `${asTyped(["cd", placeInMain])} && ` : "";
    const setup = (which: string | undefined) => `portmates setup${which ? ` ${which}` : ""}`;
    throw new PortmatesError(
      `Nothing was changed, because ${own ?? name} is a worktree. What worktrees start with is ` +
        "chosen once for all, on the main checkout: " +
        `${there}${setup(main)} --worktrees ${asTyped([script ?? "none"])}\n` +
        `To choose for this worktree alone: ${setup(own)} --start <script>`,
    );
  }
  if (script === null) return;
  if (!(await findGit(dir))) {
    throw new PortmatesError(
      `Nothing was changed, because ${printable(dir)} isn't in a git repository, so it has no ` +
        "worktrees. To choose what starts here: --start <script>",
    );
  }
  choose(dir, await readScripts(dir), script, []);
}

/** The worktrees that run keep what they were started with, so the choice comes later there. */
async function sayWhichRun(context: Context, { dir }: Checkout): Promise<void> {
  const { checkouts } = await context.registry.read();
  const running = checkouts.filter((one) => one.mainDir !== undefined && context.isRunning(one));
  const mains = await Promise.all(running.map((one) => findMain(one.dir, checkouts)));
  const names = running.filter((_, i) => mains[i]?.dir === dir).map(({ name }) => name);
  if (names.length === 0) return;
  context.out(
    `\n${joined(names)} ${names.length === 1 ? "runs" : "run"} now, so this applies there at the ` +
      "next start.",
  );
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
  const start = checkout && (await lookForStart(checkout, checkouts)).start;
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

const originOf = ({ from }: Start, { worktreeChoice }: FoundStart): string =>
  ({
    setup: "chosen",
    worktrees: `chosen for the worktrees of ${worktreeChoice?.main}`,
    last: "as it was started last",
    main: "a guess, as the main checkout is started",
    package: "a guess from package.json",
  })[from];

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
  const [how, scripts, main, project, git] = await Promise.all([
    lookForStart(found, checkouts),
    readScripts(dir),
    findMain(dir, checkouts),
    // Its folder can be gone, or have a broken portmates.json. The rest is worth showing then.
    findProject(dir).catch(() => null),
    findGit(dir).catch(() => null),
  ]);
  const { start, worktreeChoice } = how;

  out(`${name}, in ${printable(dir)}`);
  if (start) {
    const place = start.cwd === dir ? "" : `, in ${printable(start.cwd)}`;
    out(`  Starts     ${asTyped(start.command)}${place}  (${originOf(start, how)})`);
  } else if (worktreeChoice) {
    out(
      `  Starts     nothing: the worktrees of ${worktreeChoice.main} start with ` +
        `${printable(worktreeChoice.script)}, and this one doesn't have that script`,
    );
  } else {
    out("  Starts     nothing yet: start it once with `portmates run -- <command>`");
  }
  const extras = known?.setup?.extras ?? [];
  const alongside = extras.map((extra) => `${printable(extra.name)}: ${asTyped(extra.command)}`);
  out(`  With it    ${alongside.join("\n             ") || "nothing"}`);
  // Only a main checkout has them.
  if (git && git.mainDir === undefined) {
    out(`  Worktrees  ${sayWorktrees(known?.worktreeScript, scripts)}`);
    const packages = await describeInstall(dir, known?.installInWorktrees);
    if (packages !== null) out(`  Packages   ${packages}`);
    out(`  Finished   ${describeCleanUp(isOnFor(git.top, checkouts))}`);
  }
  if (project) out(`  Port       ${sayPorts(portsOf(project, checkouts), project, known)}`);
  if (scripts.length > 0) {
    out(`  Scripts    ${scripts.map((script) => printable(script.name)).join(", ")}`);
    // One that isn't registered yet has no name to be found by.
    const which = known ? `${name} ` : "";
    out(`\nChoose with \`portmates setup ${which}--start <script> --with <script>\`.`);
  }
  if (main) mentionMain(context, extras, main);
}

/** What starts in its worktrees, and how to change that. */
function sayWorktrees(script: string | undefined, scripts: Script[]): string {
  if (script === undefined) return "start as it does  (--worktrees <script> changes that)";
  const isThere = scripts.some(({ name }) => name === script);
  const where = isThere ? "" : ", though the package.json here has no such script";
  return `start with ${printable(script)}  (chosen${where}, --worktrees none takes it back)`;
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
