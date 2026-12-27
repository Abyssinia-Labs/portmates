import type { StartWishes } from "../background.ts";
import { InstallFailed } from "../install.ts";
import {
  beginRestart,
  endRestart,
  failedRestart,
  restartInTerminal,
  wasOvertaken,
} from "../restart.ts";
import { type Checkout, PortmatesError, type Restart, type StartCommand } from "../types.ts";
import { noteFailure } from "./autostart.ts";
import {
  type Context,
  errorText,
  findByName,
  lastLines,
  printable,
  proxyWarning,
  withExtras,
} from "./context.ts";
import {
  findKnown,
  planStart,
  refuseWithoutDependencies,
  sayInstall,
  start,
  untilReady,
} from "./start.ts";

/** Stops a project and starts it again as it ran. One that doesn't run is only started. */
export async function restart(
  context: Context,
  name: string | undefined,
  wait: number | null,
): Promise<number> {
  const { out, err } = context;
  const known = await findKnown(context, name);
  const ended = (output: string) => sayEnded(context, known as Checkout, output, name);
  const done = known ? await restartProject(context, known.name, sayInstall(context), ended) : null;
  if (!known || !done) return start(context, name, { wait, command: null, isRestart: true });

  const { background, proxyFailure } = done;
  const place = done.start.cwd === known.dir ? "" : `, in ${printable(done.start.cwd)}`;
  out(`Restarted ${known.name} with: ${withExtras(done.start)}${place}`);
  if (!background) out("It goes on in the terminal it was started in.");
  if (wait !== null) {
    const ready = (url: string) => `Ready at ${url}`;
    await untilReady(context, known.name, wait, { background, proxyFailure, ready, ended });
  } else if (proxyFailure !== null) err(proxyWarning(known, proxyFailure));
  return 0;
}

/** For one that came back and ended. `typed`: its name, if somebody gave that. */
function sayEnded(
  { color, errToTerminal }: Context,
  { name, run }: Checkout,
  output: string,
  typed: string | undefined,
): string {
  const lines = ownLines(output);
  const paint = (code: number, text: string) =>
    color && errToTerminal ? `\x1b[${code}m${text}\x1b[${code === 2 ? 22 : 39}m` : text;
  const again = `portmates start${typed === undefined ? "" : ` ${name}`} --wait`;
  const printed = lines.split("\n").map((line) => paint(2, `  ${line}`));
  return [
    paint(31, `${name} was started again, but ended before it was ready.`),
    ...(lines === "" ? [] : ["The last it printed:", ...printed]),
    run?.background
      ? `Fix that, then run \`${again}\`.`
      : `Its terminal says why. Fix that, then start it there again, or run \`${again}\`.`,
  ].join("\n");
}

/** The last that the project itself printed, or Portmates about it when that is all there is. */
const ownLines = (output: string): string =>
  lastLines(output.replace(/^portmates: .*$/gm, "")) || lastLines(output);

export interface Restarted {
  start: StartCommand;
  background: boolean;
  /** Why the proxy didn't start, or null. */
  proxyFailure: string | null;
}

/**
 * Stops a running project, and starts it again with the same command, folder and extras. Prints
 * nothing. Null when it doesn't run: then nothing was done. `ended` words that it came back and
 * ended at once, after it printed `output`.
 */
export async function restartProject(
  context: Context,
  name: string,
  wishes: StartWishes,
  ended = (output: string) => {
    const lines = ownLines(output);
    return `${name} was started again, but ended at once.${lines && `\nThe last it printed:\n${lines}`}`;
  },
): Promise<Restarted | null> {
  const { registry } = context;
  const restart = await beginRestart(registry, name);
  if (!restart) return null;
  const { start, background } = restart;
  const { checkouts } = await registry.read();
  const checkout = findByName({ checkouts }, name);
  try {
    // Whatever would keep it from starting has to come up while it still runs.
    await refuseHopeless(checkout, checkouts, restart);
    if (background) await context.stopProject(checkout, "restart");
  } catch (error) {
    await endRestart(registry, name, restart);
    throw error;
  }
  const proxy = context.ensureProxy().then(() => null, errorText);
  if (background) await startAgain(context, checkout, restart, wishes, ended);
  else await restartInTerminal(registry, name, restart);
  return { start, background, proxyFailure: await proxy };
}

/** Refuses what couldn't be started again now. In a terminal, `portmates run` refuses less. */
async function refuseHopeless(
  checkout: Checkout,
  checkouts: Checkout[],
  { start, background }: Restart,
): Promise<void> {
  try {
    const { obstacle } = await planStart(checkout, checkouts, start);
    if (obstacle?.kind === "gone") {
      throw new PortmatesError(`Its folder is gone: ${printable(checkout.dir)}`);
    }
    if (!background) return;
    if (obstacle?.kind === "port") throw new PortmatesError(obstacle.why);
    await refuseWithoutDependencies(checkout, checkouts);
  } catch (error) {
    throw new PortmatesError(
      `${checkout.name} goes on as it is, because it couldn't be started again now. ` +
        errorText(error),
    );
  }
}

/** The second half, for one in the background. When it fails, that is kept as after any start. */
async function startAgain(
  context: Context,
  checkout: Checkout,
  restart: Restart,
  wishes: StartWishes,
  ended: (output: string) => string,
): Promise<void> {
  const { registry } = context;
  const { name } = checkout;
  const { start } = restart;
  try {
    await context.startInBackground(checkout, start, undefined, {
      ...wishes,
      restart: restart.id,
    });
  } catch (error) {
    const reason = errorText(error);
    if (await wasOvertaken(registry, name, restart)) {
      const now = findByName(await registry.read(), name);
      throw new PortmatesError(
        context.isRunning(now)
          ? `${name} was started by somebody else while it was restarting, and runs.`
          : `${name} was stopped while it was restarting, so it wasn't started again.`,
      );
    }
    if (error instanceof InstallFailed) {
      throw new InstallFailed(`${name} was stopped to start again.\n${reason}`);
    }
    const now = findByName(await registry.read(), name);
    if (failedRestart(now)) throw new PortmatesError(ended(await context.readOutput(name)));
    const message = `It was stopped, but not started again. ${reason}`;
    await noteFailure(context, name, start, restart.at, message);
    // It was noted as a run of its own, which ended the restart.
    await registry.setRestart(name, () => ({ ...restart, refused: true }));
    throw new PortmatesError(`${name} was stopped, but couldn't be started again:\n${reason}`);
  }
}
