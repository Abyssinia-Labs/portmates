import { stat } from "node:fs/promises";
import { isMissing } from "../config.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import { dropUnusedItem } from "./autostart.ts";
import { type Context, errorText, findByName, printable, UsageError } from "./context.ts";

export async function forget(
  context: Context,
  name: string | undefined,
  yes: boolean,
  gone: boolean,
): Promise<number> {
  if (gone) {
    if (name !== undefined) throw new UsageError("Give a project's name or --gone, not both.");
    return forgetGone(context, yes);
  }
  if (name === undefined) {
    throw new UsageError("Which project? Usage: portmates forget <name>, or --gone");
  }
  const { registry, out } = context;
  const checkout = findByName(await registry.read(), name);
  if (context.isRunning(checkout)) {
    throw new PortmatesError(`${checkout.name} is running. Stop it first, then forget it.`);
  }
  const explanation =
    `This removes ${checkout.name} from Portmates, with its project window's browser profile ` +
    "and the logins in it, and its kept output.\n" +
    `The project's own files stay as they are: ${printable(checkout.dir)}`;
  if (!yes && !(await isConfirmed(context, checkout.name, explanation))) return 1;
  await forgetNow(context, checkout.name);
  out(`Forgot ${checkout.name}.`);
  return 0;
}

/** Forgets every project whose folder isn't there. */
async function forgetGone(context: Context, yes: boolean): Promise<number> {
  const { registry, out, err } = context;
  const { checkouts } = await registry.read();
  const are = await Promise.all(checkouts.map(isGone));
  const gone = checkouts.filter((checkout, i) => are[i] && !context.isRunning(checkout));
  if (gone.length === 0) {
    out("Every project's folder is there, so there is nothing to forget.");
    return 0;
  }
  const what = gone.length === 1 ? (gone[0]?.name ?? "") : `these ${gone.length} projects`;
  const explanation =
    `The ${gone.length === 1 ? "folder of this project is" : "folders of these projects are"} gone:\n` +
    `${gone.map(({ name, dir }) => `  ${name}  ${printable(dir)}`).join("\n")}\n` +
    "Forgetting removes them from Portmates, with their project windows' browser profiles and " +
    "the logins in them, and their kept output.\n" +
    "If a folder is on a disk that isn't connected now, answer no and connect it first.";
  if (!yes && !(await isConfirmed(context, what, explanation))) return 1;

  let code = 0;
  for (const checkout of gone) {
    // The disk may have been connected while the question was open.
    if (!(await isGone(checkout))) {
      out(`${checkout.name} was kept, because its folder is there again.`);
      continue;
    }
    try {
      await forgetNow(context, checkout.name);
      out(`Forgot ${checkout.name}.`);
    } catch (error) {
      err(errorText(error));
      code = 1;
    }
  }
  return code;
}

/** Not there, as opposed to there but not readable. */
export const isGone = ({ dir }: Checkout): Promise<boolean> =>
  stat(dir).then(() => false, isMissing);

/** Asks, after showing what it is about. Says so when nothing is changed. */
async function isConfirmed(context: Context, what: string, explanation: string): Promise<boolean> {
  if (context.confirm === null) {
    throw new PortmatesError(
      `Forgetting ${what} has to be confirmed, and there is no terminal to ask in. ` +
        "Add --yes to confirm it.",
    );
  }
  context.out(explanation);
  if (await context.confirm(`Forget ${what}?`)) return true;
  context.out("Nothing was changed.");
  return false;
}

/** Forgets a project after the question was answered. Prints nothing. */
export async function forgetNow(context: Context, name: string): Promise<void> {
  // It may have been started while the question was open. Its profile must survive then.
  const checkout = findByName(await context.registry.read(), name);
  if (context.isRunning(checkout)) {
    throw new PortmatesError(`${name} was started just now, so it was not forgotten.`);
  }
  // The profile goes first: when its window is still open this throws, and the record stays too.
  await context.removeProfile(name);
  await context.removeOutput(name);
  await context.registry.remove(name);
  if (checkout.autostart) await dropUnusedItem(context);
}
