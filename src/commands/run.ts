import { findProject, numbered } from "../config.ts";
import { type Context, errorText, proxyWarning } from "./context.ts";
import { dependenciesWarning } from "./start.ts";

export async function run(context: Context, command: string[]): Promise<number> {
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
  const code = await context.runProject({ registry, checkout, command, cwd });
  // Programs that redraw their output in place, like `bun --filter`, may have wiped it.
  if (warning !== null && context.errToTerminal) err(warning);
  return code;
}

/** Whether `name` is `wanted`, or `wanted` with the number it got because it was taken. */
function isNamed(name: string, wanted: string): boolean {
  const n = /-(\d+)$/.exec(name)?.[1];
  return name === wanted || (n !== undefined && name === numbered(wanted, Number(n)));
}
