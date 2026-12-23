import type { Checkout } from "../types.ts";
import { type Context, errorText, UsageError } from "./context.ts";
import { findKnown } from "./start.ts";

export async function stop(
  context: Context,
  name: string | undefined,
  all: boolean,
): Promise<number> {
  if (all) {
    if (name !== undefined) throw new UsageError("Give a project's name or --all, not both.");
    return stopAll(context);
  }
  const checkout = await findKnown(context, name);
  if (!checkout || !context.isRunning(checkout)) {
    context.out(`${checkout?.name ?? "This folder's project"} isn't running.`);
    return 0;
  }
  await context.stopProject(checkout, "one");
  context.out(`Stopped ${checkout.name}.`);
  return 0;
}

/** At once, because each may take several seconds to end. */
async function stopAll(context: Context): Promise<number> {
  const { checkouts } = await context.registry.read();
  const running = checkouts.filter(context.isRunning);
  if (running.length === 0) {
    context.out("No project is running.");
    return 0;
  }
  const stopOne = async (checkout: Checkout): Promise<boolean> => {
    try {
      await context.stopProject(checkout, "all");
      context.out(`Stopped ${checkout.name}.`);
      return true;
    } catch (error) {
      context.err(errorText(error));
      return false;
    }
  };
  const stopped = await Promise.all(running.map(stopOne));
  if (stopped.includes(true)) context.out("Start them again with `portmates resume`.");
  return stopped.includes(false) ? 1 : 0;
}
