import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Script } from "../status.ts";
import type { Checkout, ProjectStatus, StartCommand, Status } from "../types.ts";
import { typed } from "./text.ts";

/** One line of the screen that chooses what starts. */
export interface ScriptRow {
  /** Not cleaned. */
  name: string;
  /** What it runs, not cleaned. */
  runs: string;
  /** Null for the command that isn't a script: it can only stay the main one. */
  script: Script | null;
}

export interface Choice {
  rows: ScriptRow[];
  /** Which row is the main one. Null when nothing says it. */
  main: number | null;
  /** The rows that start alongside. */
  extras: number[];
}

/** The screen that chooses what starts for one project. */
export interface Setup {
  checkout: Checkout;
  /** Null until the scripts were read. */
  choice: Choice | null;
  /** What it said when it opened, to notice that this changed. */
  offered: { scripts: Script[]; choice: Choice } | null;
  selected: number;
}

/** What to save, by the names of scripts. */
export interface SavedChoice {
  /** Missing: as it is started without a choice. */
  start?: string;
  extras: string[];
  /** The scripts as they were on the screen. */
  scripts: Script[];
}

export const openSetup = (checkout: Checkout): Setup => ({
  checkout,
  choice: null,
  offered: null,
  selected: 0,
});

export const isWorktree = ({ mainDir }: Checkout): boolean => mainDir !== undefined;

/** The project that this is a worktree of, if it is registered. */
export const mainOf = ({ mainDir }: Checkout, status: Status | null): Checkout | undefined =>
  mainDir === undefined
    ? undefined
    : status?.projects.find(({ checkout }) => checkout.dir === mainDir)?.checkout;

/** What to call the project that this is a worktree of. */
export const mainName = (checkout: Checkout, status: Status | null): string =>
  mainOf(checkout, status)?.name ?? basename(checkout.mainDir ?? "");

/** What can be chosen for a project, and what is chosen now. */
function offer({ checkout, start }: ProjectStatus, scripts: Script[], status: Status): Choice {
  const { dir, setup, lastRun } = checkout;
  const rows: ScriptRow[] = scripts.map((script) => ({
    name: script.name,
    runs: script.text,
    script,
  }));
  const named = (name: string | undefined) => scripts.findIndex((script) => script.name === name);
  const indexOf = ({ command, cwd }: StartCommand) =>
    cwd === dir ? scripts.findIndex((script) => isDeepStrictEqual(script.command, command)) : -1;

  // Without a choice it starts as it was started last, or else as somebody guessed.
  const how = start?.guessed ? start : lastRun;
  let usual = how ? indexOf(how) : -1;
  // A choice is always the name of a script, even if another package manager runs it by now.
  let chosen = setup?.start ? named(setup.start.command.at(-1)) : -1;
  // A guess from package.json that isn't there any more is no way to start it.
  if (how && usual < 0 && !(start?.guessed && start.from === "package")) {
    const name = start?.guessed ? `as in ${mainName(checkout, status)}` : "as last time";
    rows.unshift({ name, runs: typed(how.command), script: null });
    usual = 0;
    if (chosen >= 0) chosen += 1;
  }
  const main = chosen >= 0 ? chosen : usual;
  const extras = (setup?.extras ?? []).flatMap(({ name }) => {
    const index = rows.findIndex(({ script }) => script?.name === name);
    return index >= 0 && index !== main ? [index] : [];
  });
  return { rows, main: main >= 0 ? main : null, extras };
}

const find = ({ checkout: { name, dir } }: Setup, status: Status): ProjectStatus | undefined =>
  status.projects.find(
    ({ checkout, gone }) => checkout.name === name && checkout.dir === dir && !gone,
  );

/** The screen once the scripts were read. Null when the project isn't there any more. */
export function withScripts(setup: Setup, scripts: Script[], status: Status): Setup | null {
  const project = find(setup, status);
  if (!project) return null;
  const choice = offer(project, scripts, status);
  return { ...setup, choice, offered: { scripts, choice }, selected: choice.main ?? 0 };
}

/** Whether this status still says what the screen was opened with. */
export function isCurrent(setup: Setup, status: Status): boolean {
  const project = find(setup, status);
  if (!project || !setup.offered) return project !== undefined;
  const { scripts, choice } = setup.offered;
  return isDeepStrictEqual(offer(project, scripts, status), choice);
}

/** What the keys can do with the selected row. */
export function can({ choice, selected }: Setup): { makeMain: boolean; toggle: boolean } {
  const isOther = choice !== null && choice.rows.length > 0 && choice.main !== selected;
  return { makeMain: isOther, toggle: isOther && choice.rows[selected]?.script != null };
}

export function moveInSetup(setup: Setup, by: number): Setup {
  if (!setup.choice) return setup;
  const last = setup.choice.rows.length - 1;
  return { ...setup, selected: Math.max(0, Math.min(last, setup.selected + by)) };
}

export function makeMain(setup: Setup): Setup {
  const { choice, selected } = setup;
  if (!choice || !can(setup).makeMain) return setup;
  const extras = choice.extras.filter((index) => index !== selected);
  return { ...setup, choice: { ...choice, main: selected, extras } };
}

/** Has the selected script start alongside, or not any more. */
export function toggle(setup: Setup): Setup {
  const { choice, selected } = setup;
  if (!choice || !can(setup).toggle) return setup;
  const extras = choice.extras.includes(selected)
    ? choice.extras.filter((index) => index !== selected)
    : [...choice.extras, selected];
  return { ...setup, choice: { ...choice, extras } };
}

export function toSave({ rows, main, extras }: Choice): SavedChoice {
  const start = main === null ? undefined : rows[main]?.script?.name;
  const scripts = rows.flatMap(({ script }) => script ?? []);
  return {
    ...(start !== undefined && { start }),
    extras: extras.flatMap((index) => rows[index]?.script?.name ?? []),
    scripts,
  };
}
