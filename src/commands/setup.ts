import { findProject } from "../config.ts";
import { findMain, findStart, readScripts, type Script } from "../status.ts";
import { type Checkout, type Extra, PortmatesError, type Setup } from "../types.ts";
import { asTyped, type Context, joined, printable, UsageError } from "./context.ts";
import { findKnown } from "./start.ts";

export interface Choice {
  /** Names of package.json scripts. */
  start: string | undefined;
  extras: string[];
  /** Back to how it is without a choice. */
  none: boolean;
}

/** Shows what starts for a project, or chooses it. What is given replaces an earlier choice. */
export async function setup(
  context: Context,
  name: string | undefined,
  { start, extras, none }: Choice,
): Promise<number> {
  const isChoosing = start !== undefined || extras.length > 0;
  if (none && isChoosing) throw new UsageError("Give --none, or --start and --with, not both.");

  let checkout = await findKnown(context, name);
  if (none && checkout) {
    await context.registry.setSetup(checkout.name, { extras: [] });
  } else if (isChoosing) {
    const { dir } = checkout ?? (await findProject(context.cwd));
    const chosen = choose(dir, await readScripts(dir), start, extras);
    checkout ??= await context.registry.ensure(context.cwd);
    await context.registry.setSetup(checkout.name, chosen);
  }
  await show(context, name);
  if (checkout && (none || isChoosing) && context.isRunning(checkout)) {
    context.out(`\n${checkout.name} is running, so this applies when it is started next.`);
  }
  return 0;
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

async function show(context: Context, typed: string | undefined): Promise<void> {
  const { out } = context;
  const known = await findKnown(context, typed);
  const project = known ?? (await findProject(context.cwd));
  const { name, dir } = project;
  const { checkouts } = await context.registry.read();
  const [start, scripts, main] = await Promise.all([
    findStart(project, checkouts),
    readScripts(dir),
    findMain(dir, checkouts),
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
  if (scripts.length > 0) {
    out(`  Scripts    ${scripts.map((script) => printable(script.name)).join(", ")}`);
    out(`\nChoose with \`portmates setup ${name} --start <script> --with <script>\`.`);
  }
  if (main) mentionMain(context, extras, main);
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
