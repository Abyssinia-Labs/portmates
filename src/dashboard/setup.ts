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
  /** Chosen for the worktrees, but this checkout has no such script. That can only be taken back. */
  isMissing?: true;
}

export interface Choice {
  rows: ScriptRow[];
  /** Which row is the main one. Null when nothing says it. */
  main: number | null;
  /** The rows that start alongside. */
  extras: number[];
  /**
   * The row that starts in its worktrees. Null: they start as this one does. Missing for a
   * project that can't have worktrees, such as a worktree.
   */
  worktrees?: number | null;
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
  /** What starts in its worktrees. Null: as it is started itself. Missing: that wasn't asked. */
  worktrees?: string | null;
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
function offer(project: ProjectStatus, scripts: Script[], status: Status): Choice {
  const { checkout, start, worktreeChoice, isMain } = project;
  const { dir, setup, lastRun, worktreeScript } = checkout;
  const rows: ScriptRow[] = scripts.map((script) => ({
    name: script.name,
    runs: script.text,
    script,
  }));
  const named = (name: string | undefined) => scripts.findIndex((script) => script.name === name);
  const indexOf = ({ command, cwd }: StartCommand) =>
    cwd === dir ? scripts.findIndex((script) => isDeepStrictEqual(script.command, command)) : -1;

  // Without a choice it starts as it was started last, or else as somebody guessed. One for all
  // worktrees counts before that, also when this one doesn't have the script.
  const how = worktreeChoice ? undefined : start?.guessed ? start : lastRun;
  let usual = how ? indexOf(how) : -1;
  // A choice is always the name of a script, even if another package manager runs it by now.
  let chosen = named(setup?.start?.command.at(-1) ?? worktreeChoice?.script);
  // A guess from package.json that isn't there any more is no way to start it.
  if (how && usual < 0 && !(start?.guessed && start.from === "package")) {
    const name = start?.guessed ? `as in ${mainName(checkout, status)}` : "as last time";
    rows.unshift({ name, runs: typed(how.command), script: null });
    usual = 0;
    if (chosen >= 0) chosen += 1;
  }
  let main = chosen >= 0 ? chosen : usual;
  if (isMain && worktreeScript !== undefined && named(worktreeScript) < 0) {
    rows.unshift({ name: worktreeScript, runs: "", script: null, isMissing: true });
    if (main >= 0) main += 1;
  }
  const extras = (setup?.extras ?? []).flatMap(({ name }) => {
    const index = rows.findIndex(({ script }) => script?.name === name);
    return index >= 0 && index !== main ? [index] : [];
  });
  // Not the row of a command that isn't a script, whatever that is called.
  const marked = rows.findIndex(
    ({ name, script, isMissing }) => name === worktreeScript && (script !== null || isMissing),
  );
  return {
    rows,
    main: main >= 0 ? main : null,
    extras,
    ...(isMain && { worktrees: marked >= 0 ? marked : null }),
  };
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
export function can({ choice, selected }: Setup) {
  const row = choice?.rows[selected];
  const isOther = row !== undefined && choice?.main !== selected;
  const isMarked = row !== undefined && choice?.worktrees === selected;
  return {
    makeMain: isOther && !row.isMissing,
    toggle: isOther && row.script !== null,
    // Without a mark they start as the main one does, so that one needs none.
    mark: isMarked || (isOther && row.script !== null && choice?.worktrees !== undefined),
  };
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

/** Has the selected script start in the worktrees, or has those follow the main one again. */
export function markForWorktrees(setup: Setup): Setup {
  const { choice, selected } = setup;
  if (!choice || !can(setup).mark) return setup;
  const worktrees = choice.worktrees === selected ? null : selected;
  return { ...setup, choice: { ...choice, worktrees } };
}

export function toSave({ rows, main, extras, worktrees }: Choice): SavedChoice {
  const start = main === null ? undefined : rows[main]?.script?.name;
  const scripts = rows.flatMap(({ script }) => script ?? []);
  return {
    ...(start !== undefined && { start }),
    extras: extras.flatMap((index) => rows[index]?.script?.name ?? []),
    ...(worktrees !== undefined && {
      worktrees: worktrees === null ? null : (rows[worktrees]?.name ?? null),
    }),
    scripts,
  };
}
