/** What the dashboard says and asks about the packages of worktrees. */
import type { Checkout, ProjectStatus } from "../types.ts";
import type { Action, StartAction, State } from "./state.ts";
import { clean, typed } from "./text.ts";

/** What has to be installed before a worktree can start, when nobody chose that yet. */
export interface InstallOffer {
  command: string[];
  /** Where, or null for the project's own folder. */
  dir: string | null;
  /** Portmates began it before, and didn't get to the end. */
  isUnfinished: boolean;
  /** The main checkout for whose worktrees it can be chosen, or null. */
  main: string | null;
}

/** "once": this time. "always": from now on, for all worktrees of its main checkout. */
export type InstallAnswer = "once" | "always";

/** The answer to the question about it, or null when this letter isn't one. */
export function answerInstall(question: StartAction, letter: string | null): StartAction | null {
  const { install } = question;
  if (!install) return null;
  if (letter === "y") return { ...question, answer: "once" };
  return letter === "a" && install.main !== null ? { ...question, answer: "always" } : null;
}

/**
 * Asks whether to install, after a start that couldn't go on without it. Null when something
 * else was opened since: a question over that would take a key that was meant for it.
 */
export function askInstall(state: State, action: Action, install: InstallOffer): State | null {
  if (action.kind !== "start" || action.install) return null;
  if (state.question || state.output || state.setup || state.cleaning) return null;
  if (state.search !== null) return null;
  const busy = state.busy.filter((id) => id !== `start ${action.checkout.name}`);
  return { ...state, busy, message: null, question: { ...action, install } };
}

/** The paragraphs of that question. */
export function installWords(
  { checkout }: StartAction,
  { command, dir, isUnfinished }: InstallOffer,
): { title: string; why: string; command: string; note: string } {
  const where = dir === null ? "its folder" : clean(dir);
  const why = isUnfinished
    ? "Only a part of them is there, so it can’t start. Portmates would remove that, run this in " +
      `${where}, and then start it:`
    : `This worktree has none yet, so it can’t start. Portmates would run this in ${where}, and ` +
      "then start it:";
  return {
    title: `Install the packages of ${clean(checkout.name)}?`,
    why,
    command: clean(typed(command)),
    note: "That also runs the install scripts of its packages. The lockfile stays as it is.",
  };
}

/** What it does now, in the details of a project that installs. */
export const installingWords = (main: Checkout | undefined): string =>
  main?.installInWorktrees
    ? `Installs its packages first, as chosen for ${clean(main.name)}’s worktrees.`
    : "Installs its packages first.";

/** The message after a start, while these still install. */
export function installingText(projects: ProjectStatus[]): string | null {
  const [first, ...others] = projects.filter(({ state }) => state === "installing");
  if (!first) return null;
  return others.length === 0
    ? `Installing the packages of ${clean(first.checkout.name)}. It starts after that, also when you quit.`
    : `Installing the packages of ${others.length + 1} projects. They start after that, also when you quit.`;
}
