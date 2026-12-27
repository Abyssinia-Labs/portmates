import { findProject, numbered } from "../config.ts";
import { nextRun, rememberTerminal } from "../restart.ts";
import type { Again } from "../runner.ts";
import { type Context, errorText, proxyWarning } from "./context.ts";
import { dependenciesWarning } from "./start.ts";

/** Runs it, and again in the same terminal for as long as it is asked to restart. */
export async function run(context: Context, command: string[]): Promise<number> {
  const { cwd } = context;
  const again: Again = { isWanted: false };
  const restoreTerminal = rememberTerminal();
  for (;;) {
    const { name, code } = await runOnce({ ...context, cwd }, command, again);
    if (!again.isWanted) return code;
    restoreTerminal();
    again.restart = await nextRun(context.registry, name);
    again.isWanted = false;
  }
}

async function runOnce(
  context: Context,
  command: string[],
  again: Again,
): Promise<{ name: string; code: number }> {
  const { registry, cwd, err } = context;
  const checkout = await registry.ensure(cwd);

  const wanted = (await findProject(cwd)).name;
  if (!isNamed(checkout.name, wanted)) {
    err(
      `This project is registered as ${checkout.name}, although its name would now be ${wanted}. ` +
        `To rename it, run \`portmates forget ${checkout.name}\` and start it again. ` +
        "That also removes the logins in its project window.",
    );
  }

  // Never refused here: somebody is looking at it, or `start` has let it pass.
  if (process.env.PORTMATES_INSTALL !== "1") {
    const missing = await dependenciesWarning(checkout, (await registry.read()).checkouts);
    if (missing !== null) err(missing);
  }

  // Side by side, so that a proxy that is slow to start doesn't hold up the project either.
  let warning: string | null = null;
  context.ensureProxy().catch((error: unknown) => {
    warning = proxyWarning(checkout, errorText(error));
    err(warning);
  });
  const code = await context.runProject({ registry, checkout, command, cwd, again });
  // Programs that redraw their output in place, like `bun --filter`, may have wiped it.
  if (warning !== null && context.errToTerminal) err(warning);
  return { name: checkout.name, code };
}

/** Whether `name` is `wanted`, or `wanted` with the number it got because it was taken. */
function isNamed(name: string, wanted: string): boolean {
  const n = /-(\d+)$/.exec(name)?.[1];
  return name === wanted || (n !== undefined && name === numbered(wanted, Number(n)));
}
