import { exists } from "../config.ts";
import { FINISHED, type Found, ITEM_NAME } from "../login-item.ts";
import { findStart, type Start } from "../status.ts";
import { type Checkout, IDLE_HOURS, PortmatesError, type StartCommand } from "../types.ts";
import {
  type Context,
  errorText,
  findByName,
  joined,
  printable,
  UsageError,
  withExtras,
} from "./context.ts";
import { dependenciesWarning, findKnown, refuseWithoutDependencies, sayReplaced } from "./start.ts";

/** Shows or changes which projects start when the person logs in, or starts them now. */
export async function autostart(
  context: Context,
  what: string | undefined,
  name: string | undefined,
): Promise<number> {
  if (what === "on" || what === "off") {
    const checkout = await findKnown(context, name);
    if (!checkout) {
      throw new PortmatesError(
        "Portmates doesn't know this folder's project yet. Start it once, with `portmates start`, " +
          "and then run this again.",
      );
    }
    await (what === "on" ? turnOn : turnOff)(context, checkout);
    return 0;
  }
  if (what === "run" && name === undefined) return startMarked(context);
  if (what !== undefined) {
    throw new UsageError(
      what === "run"
        ? "run starts every project that is marked, so it takes no name. " +
            `To start one: portmates start ${printable(name ?? "")}`
        : `Say on or off before a project's name: portmates autostart on ${printable(what)}`,
    );
  }
  const names = (await marked(context)).map((checkout) => checkout.name).sort();
  context.out(
    names.length === 0
      ? "No project starts when you log in. Mark one with `portmates autostart on <name>`."
      : `When you log in, ${joined(names)} ${names.length === 1 ? "starts" : "start"} in the ` +
          "background. `portmates autostart off <name>` undoes it.",
  );
  return 0;
}

const marked = async ({ registry }: Context): Promise<Checkout[]> =>
  (await registry.read()).checkouts.filter((checkout) => checkout.autostart);

async function turnOn(context: Context, checkout: Checkout): Promise<void> {
  const { registry, out, err } = context;
  const { name } = checkout;
  const { start, problems } = await startAtLogin(context, checkout);
  out(
    `${name} starts in the background when you log in, with: ${withExtras(start)}\n` +
      `macOS may tell you about a new background item, ${ITEM_NAME}. It runs once at login, and ends.`,
  );
  const { idleHours = IDLE_HOURS } = await registry.read();
  if (idleHours > 0) out("From now on it also stays on when nobody uses it.");
  for (const text of problems) err(text);
}

/**
 * Has a project start when the person logs in. Prints nothing: `problems` say why that
 * may not work yet. Throws, and changes nothing, when it isn't known how to start it.
 */
export async function startAtLogin(
  context: Context,
  checkout: Checkout,
): Promise<{ start: StartCommand; problems: string[] }> {
  const { registry, loginItem } = context;
  const start = await knownStart(context, checkout);
  // First, so that nothing is marked when it can't be written.
  await loginItem.install();
  await registry.setAutostart(checkout.name, true);
  const problems = await loginItem.problems([checkout.name]);
  const problem = searchProblem(await loginItem.check());
  return { start, problems: problem === null ? problems : [...problems, problem] };
}

/** Undoes startAtLogin. Prints nothing. */
export async function dontStartAtLogin(context: Context, name: string): Promise<void> {
  await context.registry.setAutostart(name, false);
  await dropUnusedItem(context);
}

async function turnOff(context: Context, { name }: Checkout): Promise<void> {
  await dontStartAtLogin(context, name);
  context.out(`${name} doesn't start when you log in.`);
}

/** Removes the login item when no project needs it any more. */
export async function dropUnusedItem(context: Context): Promise<void> {
  if ((await marked(context)).length === 0) await context.loginItem.remove();
}

/** What to say about where a login would find Portmates, or null when all is well. */
export function searchProblem(found: Found): string | null {
  switch (found) {
    case "yes":
      return null;
    case "no shell":
      return (
        "At login, your shell doesn't start as it does in a terminal, or takes too long. So " +
        "projects start without what it sets up, and may not find programs such as bun. Its " +
        "startup files may wait for something, or start another program, that needs a terminal."
      );
    case "no":
      return (
        "Nothing would start at login: Portmates isn't found there, or no Node that is new enough " +
        "for it. Install it with the Node that a new terminal uses: npm install -g portmates"
      );
  }
}

/** How it is started, if that is known for sure: at login nobody is there to ask. */
async function knownStart(
  { registry }: Context,
  { name, dir, setup, lastRun }: Checkout,
): Promise<Start> {
  if (!(await exists(dir))) {
    throw new PortmatesError(`${name} can't be started: its folder is gone: ${printable(dir)}`);
  }
  const start = await findStart(
    { dir, ...(setup && { setup }), ...(lastRun && { lastRun }) },
    (await registry.read()).checkouts,
  );
  if (start && !start.guessed) return start;
  throw new PortmatesError(
    `${name} hasn't run here yet, so how to start it would be a guess, and nobody can be asked at ` +
      `login. Start it once with \`portmates start ${name}\`, and then try again.`,
  );
}

/**
 * What the login item runs: starts the marked projects that don't run. When one doesn't start,
 * nobody is looking, so that is kept as a failed run, with the reason as its output.
 */
async function startMarked(context: Context): Promise<number> {
  const { registry, out, err } = context;
  const projects = await marked(context);
  if (projects.length === 0) {
    out("No project is marked to start at login.");
    // Left behind by an earlier version of the registry, for example.
    await context.loginItem.remove();
    return 0;
  }
  const waiting = projects.filter((checkout) => !context.isRunning(checkout));
  const proxy = waiting.length > 0 ? context.ensureProxy().then(() => null, errorText) : null;
  const started = await Promise.all(
    waiting.map(async (checkout) => {
      const { name } = checkout;
      const beganAt = Date.now();
      let start: Start | null = null;
      try {
        start = await knownStart(context, checkout);
        const { checkouts } = await registry.read();
        await refuseWithoutDependencies(checkout, checkouts);
        const warning = await dependenciesWarning(checkout, checkouts);
        if (warning !== null) err(warning);
        await context.startInBackground(checkout, start);
        out(`Started ${name} in the background with: ${withExtras(start)}`);
        const replaced = sayReplaced(checkout, start);
        if (replaced !== null) out(replaced);
        return true;
      } catch (error) {
        // Somebody was quicker, and it runs.
        if (context.isRunning(findByName(await registry.read(), name))) return true;
        const reason = errorText(error);
        err(reason.includes(name) ? reason : `${name}: ${reason}`);
        await noteFailure(
          context,
          name,
          start,
          beganAt,
          `It was not started at login. ${reason}`,
        ).catch((error) => err(errorText(error)));
        return false;
      }
    }),
  );
  for (const { name } of projects.filter((checkout) => !waiting.includes(checkout))) {
    out(`${name} is already running.`);
  }
  const proxyFailure = await proxy;
  if (proxyFailure !== null && started.includes(true)) {
    err(
      "The proxy didn't start, so http://<name>.localhost addresses won't work: " +
        `${printable(proxyFailure)}\nReach the projects with \`portmates open <name>\`.`,
    );
  }
  out(FINISHED);
  return started.includes(false) ? 1 : 0;
}

/** For a start that nobody watched: the dashboard and `output` show it like any that failed. */
export async function noteFailure(
  { registry, replaceOutput }: Pick<Context, "registry" | "replaceOutput">,
  name: string,
  start: StartCommand | null,
  beganAt: number,
  message: string,
): Promise<void> {
  const { lastRun } = findByName(await registry.read(), name);
  // Its command did start, so what it printed and how it ended are there already.
  if (lastRun && lastRun.startedAt >= beganAt) return;
  if (start) {
    const run = { pid: process.pid, startedAt: Date.now(), start, background: true };
    await registry.setRun(name, run);
    await registry.setRun(name, null, { failed: true });
  }
  await replaceOutput(name, message);
}
