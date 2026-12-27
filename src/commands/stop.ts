import { isBetween } from "../restart.ts";
import type { Checkout } from "../types.ts";
import { type Context, errorText, onLocalhost, UsageError } from "./context.ts";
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
  if (!checkout || !(context.isRunning(checkout) || isBetween(checkout))) {
    context.out(`${checkout?.name ?? "This folder's project"} isn't running.`);
    await givePortsBack(context);
    return 0;
  }
  await context.stopProject(checkout, "one");
  context.out(`Stopped ${checkout.name}.`);
  return 0;
}

/** At once, because each may take several seconds to end. */
async function stopAll(context: Context): Promise<number> {
  const { checkouts } = await context.registry.read();
  const running = checkouts.filter((one) => context.isRunning(one) || isBetween(one));
  if (running.length === 0) {
    context.out("No project is running.");
    await givePortsBack(context);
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

/**
 * After the last project was stopped because nobody used it, the proxy keeps the ports, so that
 * it can be started from its address. Somebody who stops projects wants them back.
 */
async function givePortsBack(context: Context): Promise<void> {
  const ports = context.proxyPorts();
  if (ports.length === 0) return;
  const { checkouts } = await context.registry.read();
  if (checkouts.some((one) => context.isRunning(one) || isBetween(one))) return;
  await context.registry.releasePorts();
  context.out(`Portmates gives back ${onLocalhost(ports)}.`);
}
