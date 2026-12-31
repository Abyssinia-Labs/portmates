import { stat } from "node:fs/promises";
import { isMissing } from "../config.ts";
import { areFinished, type Finished, isFinished } from "../finished.ts";
import { isBetween } from "../restart.ts";
import { lastUsed } from "../status.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import { dropUnusedItem } from "./autostart.ts";
import { dropUnusedDaily } from "./clean-up.ts";
import { type Context, errorText, findByName, printable, UsageError } from "./context.ts";

export async function forget(
  context: Context,
  name: string | undefined,
  yes: boolean,
  { gone, finished }: { gone: boolean; finished: boolean },
): Promise<number> {
  if ([name !== undefined, gone, finished].filter(Boolean).length > 1) {
    throw new UsageError("Give a project's name, --gone or --finished, and only one of them.");
  }
  if (gone) return forgetGone(context, yes);
  if (finished) return forgetFinished(context, yes);
  if (name === undefined) {
    throw new UsageError("Which project? Usage: portmates forget <name>, --gone or --finished");
  }
  const { registry, out } = context;
  const checkout = findByName(await registry.read(), name);
  if (context.isRunning(checkout) || isBetween(checkout)) {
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
  const { registry, out } = context;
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

  return forgetEach(context, gone, async (checkout) =>
    // The disk may have been connected while the question was open.
    (await isGone(checkout)) ? null : "its folder is there again",
  );
}

export const NONE_FINISHED =
  "No worktree is finished, so there is nothing to forget.\n" +
  "One is finished when it wasn't started for 2 days, nothing in it is unsaved, and its " +
  "work is in the main branch.";

export async function findFinished(
  context: Context,
): Promise<{ checkout: Checkout; verdict: Finished }[]> {
  const { checkouts } = await context.registry.read();
  const are = await Promise.all(checkouts.map(isGone));
  const stopped = checkouts.filter((checkout, i) => !are[i] && !context.isRunning(checkout));
  const verdicts = await areFinished(stopped);
  return stopped.flatMap((checkout, i) => {
    const verdict = verdicts[i];
    return verdict ? [{ checkout, verdict }] : [];
  });
}

/** Forgets every worktree whose work is done. */
async function forgetFinished(context: Context, yes: boolean): Promise<number> {
  const finished = await findFinished(context);
  if (finished.length === 0) {
    context.out(NONE_FINISHED);
    return 0;
  }
  const one = finished.length === 1;
  const what = one ? (finished[0]?.checkout.name ?? "") : `these ${finished.length} worktrees`;
  const listed = finished.map(({ checkout, verdict }) => {
    const { name, dir } = checkout;
    return `  ${name}  ${printable(dir)}\n    ${whyFinished(checkout, verdict)}`;
  });
  const explanation =
    `${one ? "This worktree is" : "These worktrees are"} finished:\n${listed.join("\n")}\n` +
    `Forgetting removes ${one ? "it" : "them"} from Portmates, with ` +
    `${one ? "its project window's browser profile" : "their project windows' browser profiles"} ` +
    `and the logins in ${one ? "it, and its" : "them, and their"} kept output.\n` +
    `${one ? "Its folder and branch stay as they are." : "Their folders and branches stay as they are."}`;
  if (!yes && !(await isConfirmed(context, what, explanation))) return 1;
  const chosen = finished.map(({ checkout }) => checkout);
  return forgetEach(context, chosen, (checkout) => whyKept(context, checkout));
}

function whyFinished(checkout: Checkout, { main }: Finished): string {
  const work =
    main === null
      ? "Its work was pushed and its remote branch is gone"
      : `Its work is in ${printable(main)}`;
  const last = lastUsed(checkout);
  const days = Math.floor((Date.now() - last) / (24 * 3600_000));
  const ran = last > 0 ? `it last ran ${days} days ago` : "it never ran";
  return `${work}, nothing in it is unsaved, and ${ran}.`;
}

/** Why a worktree that was finished isn't forgotten after all. Null: it still is. */
export async function whyKept(context: Context, { name, dir }: Checkout): Promise<string | null> {
  const checkout = findByName(await context.registry.read(), name);
  if (checkout.dir !== dir) return "another folder has that name now";
  if (context.isRunning(checkout) || isBetween(checkout)) return "it was started just now";
  const verdict = await isFinished(checkout);
  if (verdict) return null;
  return verdict === null
    ? "git can't tell any more whether it is finished"
    : "it changed, and isn't finished any more";
}

/** For the dashboard. Fails when it isn't finished any more. */
export async function forgetIfFinished(context: Context, checkout: Checkout): Promise<void> {
  const why = await whyKept(context, checkout);
  if (why !== null) throw new PortmatesError(`${checkout.name} was kept, because ${why}.`);
  await forgetNow(context, checkout.name);
}

/** One after the other. `whyNot` looks at each once more right before, and may keep it. */
async function forgetEach(
  context: Context,
  checkouts: Checkout[],
  whyNot: (checkout: Checkout) => Promise<string | null>,
): Promise<number> {
  let code = 0;
  for (const checkout of checkouts) {
    try {
      const why = await whyNot(checkout);
      if (why !== null) {
        context.out(`${checkout.name} was kept, because ${why}.`);
        continue;
      }
      await forgetNow(context, checkout.name);
      context.out(`Forgot ${checkout.name}.`);
    } catch (error) {
      context.err(errorText(error));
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
  if (context.isRunning(checkout) || isBetween(checkout)) {
    throw new PortmatesError(`${name} was started just now, so it was not forgotten.`);
  }
  // The profile goes first: when its window is still open this throws, and the record stays too.
  await context.removeProfile(name);
  await context.removeOutput(name);
  await context.registry.remove(name);
  if (checkout.autostart) await dropUnusedItem(context);
  if (checkout.cleanUp) await dropUnusedDaily(context);
}
