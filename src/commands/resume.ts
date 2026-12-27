import { startOf } from "../registry.ts";
import { findStartAgain, readProjects } from "../status.ts";
import type { Checkout } from "../types.ts";
import { type Context, errorText, printable, withExtras } from "./context.ts";
import {
  dependenciesWarning,
  refuseWithoutDependencies,
  sayInstall,
  sayReplaced,
} from "./start.ts";

/** Starts what ran when everything was stopped, by the person or by a restart of the Mac. */
export async function resume(context: Context): Promise<number> {
  const { projects, resume } = await readProjects(context);
  if (resume.length === 0) {
    context.out(
      "There is nothing to resume. `portmates start <name>` starts a project, and " +
        "`portmates list` shows them all.",
    );
    return 0;
  }
  const { checkouts } = await context.registry.read();
  const installing = sayInstall(context, false);
  const startOne = async (checkout: Checkout) => {
    const { name } = checkout;
    try {
      const start = await findStartAgain(checkout, checkouts);
      if (!start) return true;
      await refuseWithoutDependencies(checkout, checkouts);
      const warning = await dependenciesWarning(checkout, checkouts);
      if (warning !== null) context.err(warning);
      await context.startInBackground(checkout, startOf(start), undefined, installing);
      context.out(`Started ${name} in the background with: ${withExtras(start)}`);
      const replaced = sayReplaced(checkout, start);
      if (replaced !== null) context.out(replaced);
      return true;
    } catch (error) {
      // Several fail side by side, and not every message has the project's name.
      const reason = errorText(error);
      context.err(reason.includes(name) ? reason : `${name}: ${reason}`);
      return false;
    }
  };

  const proxy = context.ensureProxy().then(() => null, errorText);
  const started = await Promise.all(
    projects.flatMap(({ checkout }) =>
      resume.includes(checkout.name) ? [startOne(checkout)] : [],
    ),
  );
  const proxyFailure = await proxy;
  if (proxyFailure !== null && started.includes(true)) {
    context.err(
      `The proxy didn't start, so their http://<name>.localhost addresses won't work: ` +
        `${printable(proxyFailure)}\nReach them with \`portmates open <name>\`.`,
    );
  }
  return started.includes(false) ? 1 : 0;
}
