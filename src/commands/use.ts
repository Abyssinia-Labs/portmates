import type { RegistryState } from "../types.ts";
import {
  type Context,
  findByName,
  localhosts,
  onLocalhost,
  plainPorts,
  UsageError,
} from "./context.ts";

export async function use(
  context: Context,
  name: string | undefined,
  none: boolean,
): Promise<number> {
  const { registry, out } = context;
  if (none) return useNone(context, name);
  if (name === undefined) {
    throw new UsageError("Give a project's name, or --none to send plain localhost to no project.");
  }
  const checkout = findByName(await registry.read(), name);
  await sendLocalhost(context, checkout.name);
  out(`${checkout.name} now gets plain ${localhosts(checkout)}.`);
  if (!context.isRunning(checkout)) out("It isn't running at the moment.");
  return 0;
}

/** Changes who has plain localhost, as Registry.setDefault does. */
export async function sendLocalhost(
  context: Context,
  name: string | null,
  ports?: number[],
): Promise<void> {
  // An older proxy knows only the latest choice, so it would take the other ports from theirs.
  if (context.otherProxy()?.older) await context.ensureProxy();
  await context.registry.setDefault(name, ports);
}

/** `which`: a project's name or a port. Without it, for all. */
async function useNone(context: Context, which: string | undefined): Promise<number> {
  const { registry, out } = context;
  if (which === undefined) {
    await sendLocalhost(context, null);
    out("Plain localhost now shows the list of running projects.");
    return 0;
  }
  const state = await registry.read();
  const port = portIn(state, which);
  if (port !== null) {
    if (!state.plainLocalhost?.some((choice) => choice.port === port)) {
      out(`No project has plain localhost:${port}.`);
      return 0;
    }
    await sendLocalhost(context, null, [port]);
    out(`Plain localhost:${port} now shows the list of running projects.`);
    return 0;
  }
  const checkout = findByName(state, which);
  const ports = plainPorts(state, checkout);
  if (ports.length === 0) {
    out(`${checkout.name} doesn't have plain localhost on any port.`);
    return 0;
  }
  await sendLocalhost(context, null, ports);
  out(
    `Plain ${onLocalhost(ports)} now ${ports.length === 1 ? "shows" : "show"} ` +
      "the list of running projects.",
  );
  return 0;
}

/** A project can have a number as its name. Then that is what is meant. */
function portIn({ checkouts }: RegistryState, which: string): number | null {
  if (!/^\d+$/.test(which) || checkouts.some(({ name }) => name === which)) return null;
  return Number(which);
}
