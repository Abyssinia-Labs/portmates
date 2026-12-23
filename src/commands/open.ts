import { type Context, findByName } from "./context.ts";

export async function open(context: Context, name: string | undefined): Promise<number> {
  const { registry } = context;
  const checkout =
    name === undefined
      ? await registry.ensure(context.cwd)
      : findByName(await registry.read(), name);
  await context.openWindow(checkout);
  if (!context.isRunning(checkout)) {
    context.err(
      `${checkout.name} isn't running, so its window can't show it yet. ` +
        `Start it with \`portmates start ${checkout.name}\`, then reload the page.`,
    );
  }
  return 0;
}
