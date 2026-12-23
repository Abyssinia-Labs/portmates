import { PortmatesError } from "../types.ts";
import type { Context } from "./context.ts";
import { findKnown } from "./start.ts";

export async function output(context: Context, name: string | undefined): Promise<number> {
  const checkout = await findKnown(context, name);
  if (!checkout) {
    throw new PortmatesError(
      "This folder's project hasn't been started yet. Start it with `portmates start`, " +
        "or `portmates list` shows the ones there are.",
    );
  }
  if (context.isRunning(checkout) && !checkout.run?.background) {
    // Anything kept would be from an earlier run, and look like this one's.
    context.err(`${checkout.name} runs in a terminal, so what it prints is only there.`);
    return 0;
  }
  const text = await context.readOutput(checkout.name);
  if (text === "") {
    context.err(`There is no output of ${checkout.name}. Only runs in the background keep it.`);
  } else {
    context.out(text.replace(/\n$/, ""));
  }
  return 0;
}
