import { basename } from "node:path";
import { shortName } from "../dashboard/state.ts";
import { memory } from "../dashboard/text.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import {
  deleteFolder,
  type Look,
  lookAtFolder,
  lookAtFolders,
  type Stays,
  stays,
  workingIn,
} from "../worktree-folder.ts";
import { type Context, errorText, joined, printable, UsageError } from "./context.ts";
import { findFinished, forgetNow, NONE_FINISHED, whyKept } from "./forget.ts";

/** A finished worktree, with what the question said about its folder. */
export interface Chosen {
  checkout: Checkout;
  look: Look;
}

/** `portmates forget --finished --delete-folders` */
export async function forgetWithFolders(
  context: Context,
  { name, gone, finished, yes }: { name?: string; gone: boolean; finished: boolean; yes: boolean },
): Promise<number> {
  if (!finished || gone || name !== undefined) {
    throw new UsageError(
      "--delete-folders only goes with --finished: portmates forget --finished --delete-folders",
    );
  }
  if (!yes && context.confirm === null) {
    throw new PortmatesError(
      "Deleting folders has to be confirmed, and there is no terminal to ask in. " +
        "Run it in a terminal, or add --yes to confirm it.",
    );
  }
  const checkouts = (await findFinished(context)).map(({ checkout }) => checkout);
  if (checkouts.length === 0) {
    context.out(NONE_FINISHED);
    return 0;
  }
  const chosen = await lookAtEach(context, checkouts);
  if (!yes) {
    context.out(`${explain(chosen, context.color)}\n`);
    if (!(await context.confirm?.(question(chosen)))) {
      context.out("Nothing was changed.");
      return 1;
    }
    context.out("");
  }
  const outcome = await forgetAndDelete(context, chosen);
  // What was just listed isn't said again.
  const lines = sayOutcome(outcome, yes ? "why" : "nothing");
  if (lines.length > 0) context.out(lines.join("\n"));
  for (const each of outcome.kept) context.out(each);
  for (const each of outcome.failed) context.err(each);
  return outcome.failed.length > 0 ? 1 : 0;
}

export async function lookAtEach(
  { registry }: Context,
  checkouts: Checkout[],
  signal?: AbortSignal,
): Promise<Chosen[]> {
  const { checkouts: known } = await registry.read();
  const looks = await lookAtFolders(checkouts, known, signal && { signal });
  return checkouts.map((checkout, i) => ({ checkout, look: looks[i] as Look }));
}

function explain(chosen: Chosen[], color: boolean): string {
  const going = chosen.flatMap(({ checkout: { name }, look }) =>
    stays(look) ? [] : [{ name, ...look }],
  );
  const staying = chosen.flatMap(({ checkout: { name }, look }) =>
    stays(look) ? [`  ${name}: ${look.why}`] : [],
  );
  const parts: string[] = [];
  if (going.length > 0) {
    const longest = Math.max(...going.map(({ name }) => name.length));
    const listed = going.map(({ name, size, ignored }) => {
      const what = [...new Set(ignored.map((path) => printable(basename(path))))].join(", ");
      const row = `  ${name.padEnd(longest)}    ${memory(size)}`;
      if (what === "") return row;
      return `${row.padEnd(longest + 16)}${color ? `\x1b[2m${what}\x1b[0m` : what}`;
    });
    const one = going.length === 1;
    const title = one
      ? "This worktree is finished, and its folder can go:"
      : "These worktrees are finished, and their folders can go:";
    parts.push([title, ...listed].join("\n"));
  }
  if (staying.length > 0) {
    const title =
      staying.length === 1
        ? "This one is only forgotten, and keeps its folder:"
        : `These ${staying.length} are only forgotten, and keep their folders:`;
    parts.push([title, ...staying].join("\n"));
  }
  const kept = "Portmates also deletes the sign-ins and the output that it kept of them.";
  if (going.length === 0) return [...parts, kept].join("\n\n");
  const branches =
    going.length === 1
      ? "Its branch stays, and everything on it."
      : "Their branches stay, and everything on them.";
  const what = going.some(({ ignored }) => ignored.length > 0)
    ? "On the right is what git doesn’t keep, such as local test data. It goes for good, with the\n" +
      `packages. ${branches}`
    : `What is in ${going.length === 1 ? "it" : "them"} goes for good. ${branches}`;
  return [...parts, `${what}\n${kept}`].join("\n\n");
}

function question(chosen: Chosen[]): string {
  const { length } = chosen;
  const going = chosen.filter(({ look }) => !stays(look)).length;
  const what = length === 1 ? (chosen[0]?.checkout.name ?? "") : `${length} worktrees`;
  if (going === 0) return `Forget ${what}?`;
  const folders = going === 1 ? (length === 1 ? "its folder" : "1 folder") : `${going} folders`;
  return `Forget ${what} and delete ${folders}?`;
}

export interface Outcome {
  /** How many were forgotten. */
  forgotten: number;
  /** How many of these have no folder any more. */
  deleted: number;
  /** In bytes, also by a folder whose record couldn't be removed. */
  freed: number;
  /** Those that were forgotten and have their folder. `isKnown`: the question said so. */
  staying: { checkout: Checkout; look: Stays; isKnown: boolean }[];
  /** What to say about those that weren't forgotten, because they aren't finished any more. */
  kept: string[];
  /** The same for those where something went wrong. */
  failed: string[];
  /** All that weren't forgotten. */
  left: Checkout[];
}

/**
 * Forgets finished worktrees and deletes their folders, one after the other, after the question
 * was answered. Looks at each once more right before. Never throws for one of them.
 */
export async function forgetAndDelete(context: Context, chosen: Chosen[]): Promise<Outcome> {
  const outcome: Outcome = {
    forgotten: 0,
    deleted: 0,
    freed: 0,
    staying: [],
    kept: [],
    failed: [],
    left: [],
  };
  for (const { checkout, look } of chosen) {
    const { name } = checkout;
    let isDeleted = false;
    try {
      const now = await lookAgain(context, checkout, look);
      // After the slow part, and before anything else counts.
      const why = await whyKept(context, checkout);
      if (why !== null) {
        outcome.kept.push(`${name} was kept, because ${why}.`);
        outcome.left.push(checkout);
        continue;
      }
      const reason = stays(now) ? now : await workingIn(checkout);
      if (!reason && !stays(now)) {
        // Its record couldn't go then, and the folder shouldn't without it.
        if (await context.isWindowOpen(name)) {
          throw new PortmatesError(
            `${name}'s window is still open, so nothing of it was deleted.\n` +
              "Switch to it, quit it with Cmd+Q (closing it is not enough), then try again.",
          );
        }
        await deleteFolder(checkout);
        isDeleted = true;
        outcome.freed += now.size;
      }
      await forgetNow(context, name);
      outcome.forgotten += 1;
      if (reason) outcome.staying.push({ checkout, look: reason, isKnown: stays(look) });
      else outcome.deleted += 1;
    } catch (error) {
      const text = errorText(error);
      outcome.left.push(checkout);
      outcome.failed.push(
        isDeleted ? `The folder of ${name} was deleted, but it wasn’t forgotten: ${text}` : text,
      );
    }
  }
  return outcome;
}

/** What the question said counts: a folder that was to stay stays, and nothing goes unnamed. */
async function lookAgain(context: Context, checkout: Checkout, before: Look): Promise<Look> {
  if (stays(before)) return before;
  const { checkouts } = await context.registry.read();
  const now = await lookAtFolder(checkout, checkouts);
  if (stays(now)) return now;
  const added = now.ignored.filter((path) => !before.ignored.includes(path));
  if (added.length === 0) return now;
  const what = joined(added.map(printable));
  return { why: `it has ${what} now, which wasn’t there before`, about: "other" };
}

/** How it went, in sentences. `known`: what to say about folders that were known to stay. */
export function sayOutcome(
  { forgotten, deleted, freed, staying }: Outcome,
  known: "nothing" | "name" | "why",
  nameOf = ({ name }: Checkout): string => name,
): string[] {
  const lines: string[] = [];
  if (forgotten > 0) {
    const what = `Forgot ${forgotten} worktree${forgotten === 1 ? "" : "s"}`;
    let folders = "";
    if (deleted > 0) {
      folders =
        forgotten === 1
          ? " and deleted its folder"
          : ` and deleted ${deleted === forgotten ? "" : `${deleted} of `}their folders`;
    }
    const space = freed > 0 ? ` That freed ${memory(freed)}.` : "";
    lines.push(`${what}${folders}.${space}`);
  }
  const explained = staying.filter(({ isKnown }) => !isKnown || known === "why");
  const named = known === "name" ? staying.filter(({ isKnown }) => isKnown) : [];
  if (named.length > 0) {
    const names = joined(named.map(({ checkout }) => nameOf(checkout)));
    lines.push(
      named.length === 1
        ? `The folder of ${names} is still there.`
        : `The folders of ${names} are still there.`,
    );
  }
  for (const { checkout, look } of explained) {
    lines.push(`The folder of ${nameOf(checkout)} is still there, because ${look.why}.`);
  }
  return lines;
}

/** What a worktree is called below its project, or its whole name when they are of several. */
export function shortNames(chosen: Checkout[], all: Checkout[]): (checkout: Checkout) => string {
  if (new Set(chosen.map(({ mainDir }) => mainDir)).size > 1) return ({ name }) => name;
  return ({ name, mainDir = "" }) =>
    shortName(name, all.find(({ dir }) => dir === mainDir)?.name ?? basename(mainDir));
}
