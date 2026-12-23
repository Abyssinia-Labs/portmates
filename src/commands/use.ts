import { type Context, findByName, localhosts, UsageError } from "./context.ts";

export async function use(
  context: Context,
  name: string | undefined,
  none: boolean,
): Promise<number> {
  if (none === (name !== undefined)) {
    throw new UsageError("Give a project's name, or --none to send plain localhost to no project.");
  }
  const { registry, out } = context;
  if (name === undefined) {
    await registry.setDefault(null);
    out("Plain localhost now shows the list of running projects.");
    return 0;
  }
  const checkout = findByName(await registry.read(), name);
  await registry.setDefault(checkout.name);
  out(`${checkout.name} now gets plain ${localhosts(checkout)}.`);
  if (!context.isRunning(checkout)) out("It isn't running at the moment.");
  return 0;
}
