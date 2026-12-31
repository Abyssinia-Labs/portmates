/** Cleaning up in the dashboard: the question about one project, and the screen about all. */
import { isDeepStrictEqual } from "node:util";
import type { Branch, KeptItem } from "../clean-up/kept.ts";
import { filesDir } from "../clean-up/kept.ts";
import type { NeedsYou, Report } from "../clean-up/records.ts";
import { isOnFor } from "../clean-up/worktrees.ts";
import type { Checkout, Status } from "../types.ts";
import type { Key } from "./keys.ts";
import type { DashboardStatus, Question, State, Step } from "./state.ts";
import { clean } from "./text.ts";

/** What there is to say about clean-up. */
export interface CleanUps {
  /** How it went last in each project. Those where it is off need nobody. */
  reports: Report[];
  /** What can be brought back, the latest first. */
  kept: KeptItem[];
}

/** What would go now, exactly. */
export interface Preview {
  worktrees: {
    dir: string;
    name: string;
    /** In bytes, without packages. */
    size: number;
    /** What only it has, and is kept. As paths in it. */
    files: string[];
    /** Used in the last 2 days: somebody said that it is done. */
    isFresh: boolean;
  }[];
  /** The finished ones that stay after all, and why. */
  staying: { name: string; why: string }[];
  /** Other local branches whose work is in main. */
  branches: Branch[];
  /** The main branch's name. */
  main: string;
}

/** Cleans up the finished worktrees of one project. */
export interface CleanUpQuestion {
  kind: "cleanUp";
  /** The folder of the main checkout, and what it is called. */
  dir: string;
  name: string;
  /** The ones that Portmates lists as finished. */
  finished: Checkout[];
  /** It happens by itself there already. */
  isOn: boolean;
  /** Missing until that is known. A text: why it can't be. */
  preview?: Preview | string;
  /** From now on it happens once a day. */
  always?: true;
}

/** What a person decides on the screen about clean-up. */
export type CleanUpDecision =
  /** Cleans up one that needed a person, and keeps what would be lost. */
  | { kind: "keepAndClean"; top: string; project: string; needs: NeedsYou }
  /** Stops what was left running in it first. */
  | { kind: "stopAndClean"; top: string; project: string; needs: NeedsYou }
  | { kind: "stopAsking"; needs: NeedsYou }
  | { kind: "bringBack"; item: KeptItem }
  /** Before its time. */
  | { kind: "dropKept"; item: KeptItem }
  | { kind: "showFolder"; dir: string; name: string };

export type CleanUpAction = CleanUpQuestion | CleanUpDecision;

/** The screen about clean-up. */
export interface CleanUpScreen {
  /** The id of a row. */
  selected: string | null;
  index: number;
}

export type CleanUpRow =
  | { kind: "needs"; id: string; top: string; project: string; needs: NeedsYou }
  | { kind: "kept"; id: string; project: string; item: KeptItem };

export const needsRows = ({ cleanUps }: DashboardStatus) =>
  (cleanUps?.reports ?? [])
    .flatMap(({ top, name, needs }) =>
      needs.map((one) => ({
        kind: "needs" as const,
        id: `needs ${one.dir}`,
        top,
        project: name,
        needs: one,
      })),
    )
    .sort((a, b) => (a.needs.name < b.needs.name ? -1 : 1));

export const cleanUpRows = (status: DashboardStatus): CleanUpRow[] => [
  ...needsRows(status),
  ...(status.cleanUps?.kept ?? []).map((item) => ({
    kind: "kept" as const,
    id: `kept ${item.id}`,
    project: item.main,
    item,
  })),
];

export const problemsOf = ({ cleanUps }: DashboardStatus): string[] =>
  (cleanUps?.reports ?? []).flatMap(({ problems }) => problems);

/** Whether there is anything on that screen. */
export const hasCleanUps = (status: DashboardStatus): boolean =>
  cleanUpRows(status).length > 0 || problemsOf(status).length > 0;

/** Whether finished worktrees of the project in this folder are cleaned up by themselves. */
export const isCleanedUp = (status: Status, dir: string): boolean =>
  isOnFor(
    dir,
    status.projects.map(({ checkout }) => checkout),
  );

/** The question about the finished worktrees of a project, or null when it has none. */
export function cleanUpOf(
  status: DashboardStatus,
  { dir, name }: { dir: string; name: string },
  all: Checkout[],
): CleanUpQuestion | null {
  const finished = all.filter(({ mainDir }) => mainDir === dir);
  if (finished.length === 0) return null;
  return { kind: "cleanUp", dir, name, finished, isOn: isCleanedUp(status, dir) };
}

export const cleanUpIds = (action: CleanUpAction): string[] => {
  switch (action.kind) {
    case "cleanUp":
      return [
        `clean up ${action.dir}`,
        // Until a read shows that they are gone.
        ...action.finished.map(({ name }) => `forget ${name}`),
      ];
    case "keepAndClean":
    case "stopAndClean":
    case "stopAsking":
      return [`needs ${action.needs.dir}`];
    case "bringBack":
    case "dropKept":
      return [`kept ${action.item.id}`];
    case "showFolder":
      return ["showFolder"];
  }
};

/** What the keys do on that screen with the selected row. */
export interface CleanUpChoices {
  /** c: directly, since it can be undone. */
  keep: CleanUpDecision | null;
  /** x: after a question. */
  ask: Extract<CleanUpDecision, { kind: "stopAndClean" | "dropKept" }> | null;
  open: CleanUpDecision | null;
  stopAsking: CleanUpDecision | null;
  bringBack: CleanUpDecision | null;
}

const NOTHING: CleanUpChoices = {
  keep: null,
  ask: null,
  open: null,
  stopAsking: null,
  bringBack: null,
};

export const selectedCleanUp = (state: State): CleanUpRow | null =>
  (state.status && cleanUpRows(state.status).find(({ id }) => id === state.cleaning?.selected)) ||
  null;

export function cleanUpChoices(state: State): CleanUpChoices {
  const row = selectedCleanUp(state);
  if (!row || state.busy.includes(row.id)) return NOTHING;
  if (row.kind === "needs") {
    const { top, project, needs } = row;
    const { unsaved, missing, programs, branch } = needs;
    const about = { top, project, needs };
    // Commits on no branch would be lost after some days.
    const isLoose = missing > 0 && branch === null;
    return {
      ...NOTHING,
      keep:
        (unsaved.length > 0 || missing > 0) && !isLoose ? { kind: "keepAndClean", ...about } : null,
      ask: programs.length > 0 ? { kind: "stopAndClean", ...about } : null,
      open: { kind: "showFolder", dir: needs.dir, name: needs.name },
      stopAsking: { kind: "stopAsking", needs },
    };
  }
  const { item } = row;
  const hasFiles = item.kind === "worktree" && item.files.length > 0;
  return {
    ...NOTHING,
    ask: { kind: "dropKept", item },
    open: hasFiles ? { kind: "showFolder", dir: filesDir(item), name: item.name } : null,
    bringBack: { kind: "bringBack", item },
  };
}

/** Opens the screen, or keeps its selection on a row that is there. */
export function settleCleanUp(state: State): State {
  const { cleaning, status } = state;
  if (!cleaning || !status) return state;
  const rows = cleanUpRows(status);
  const found = rows.findIndex(({ id }) => id === cleaning.selected);
  const index = found >= 0 ? found : Math.max(0, Math.min(cleaning.index, rows.length - 1));
  const selected = rows[index]?.id ?? null;
  if (index === cleaning.index && selected === cleaning.selected) return state;
  return { ...state, cleaning: { selected, index } };
}

export const openCleanUp = (state: State): State =>
  settleCleanUp({ ...state, cleaning: { selected: null, index: 0 } });

export function pressInCleanUp(
  state: State,
  key: Key,
  begin: (state: State, action: CleanUpAction) => Step,
): Step {
  const only = (next: State): Step => ({ state: next, action: null });
  const letter = key.kind === "text" ? key.text : null;
  const { cleaning, status } = state;
  if (letter === "q") return { state, action: { kind: "quit" } };
  if (!cleaning || !status || key.kind === "escape" || letter === "v") {
    return only({ ...state, cleaning: null });
  }
  const move = (by: number) => {
    const rows = cleanUpRows(status);
    const index = Math.max(0, Math.min(rows.length - 1, cleaning.index + by));
    return only({ ...state, cleaning: { selected: rows[index]?.id ?? null, index } });
  };
  if (key.kind === "up" || letter === "k") return move(-1);
  if (key.kind === "down" || letter === "j") return move(1);
  const { keep, ask, open, stopAsking, bringBack } = cleanUpChoices(state);
  if (letter === "x") return only(ask ? { ...state, question: ask } : state);
  const action = { c: keep, o: open, n: stopAsking, r: bringBack }[letter ?? ""] ?? null;
  return action ? begin(state, action) : only(state);
}

/** What y, a and f do in the question about a project. */
export function answerCleanUp(
  question: CleanUpQuestion,
  letter: string | null,
): CleanUpQuestion | { kind: "clear"; checkouts: Checkout[]; finished: Checkout[] } | null {
  const { finished, preview, isOn } = question;
  // These are listed, whatever else is found.
  if (letter === "f") return { kind: "clear", checkouts: finished, finished };
  if (preview === undefined || typeof preview === "string") return null;
  if (letter === "y" && goesIn(preview)) return question;
  return letter === "a" && !isOn ? { ...question, always: true } : null;
}

export const goesIn = ({ worktrees, branches }: Preview): boolean =>
  worktrees.length + branches.length > 0;

/** The question, once it is known what would go, if it is still the one that was asked. */
export function withPreview(
  state: State,
  asked: CleanUpQuestion,
  preview: Preview | string,
): State {
  return state.question === asked ? { ...state, question: { ...asked, preview } } : state;
}

/** Whether what is asked is still so. `finished` are the ones that are finished by now. */
export function isStillAsked(
  question: Extract<Question, CleanUpAction>,
  status: DashboardStatus,
  finished: Checkout[],
): boolean {
  if (question.kind === "cleanUp") {
    const now = new Set(finished.map(({ name, dir }) => `${name} ${dir}`));
    return (
      question.isOn === isCleanedUp(status, question.dir) &&
      question.finished.every(({ name, dir }) => now.has(`${name} ${dir}`))
    );
  }
  return cleanUpRows(status).some((row) =>
    question.kind === "stopAndClean"
      ? row.kind === "needs" && isDeepStrictEqual(row.needs, question.needs)
      : row.kind === "kept" && question.kind === "dropKept" && row.item.id === question.item.id,
  );
}

/** What it is about: "shop-fix-login" or "34 branches of shop". */
export function nameOfKept(item: KeptItem): string {
  if (item.kind === "worktree") return clean(item.name);
  const { length } = item.branches;
  return `${length === 1 ? "1 branch" : `${length} branches`} of ${clean(item.main)}`;
}

/** What it does now, for the message after quitting: "bringing back shop-fix". */
export function doingCleanUp(action: CleanUpAction): string {
  switch (action.kind) {
    case "cleanUp":
      return `cleaning up ${clean(action.name)}`;
    case "keepAndClean":
    case "stopAndClean":
      return `cleaning up ${clean(action.needs.name)}`;
    case "stopAsking":
      return `noting that ${clean(action.needs.name)} stays`;
    case "bringBack":
      return `bringing back ${nameOfKept(action.item)}`;
    case "dropKept":
      return `deleting what was kept of ${nameOfKept(action.item)}`;
    case "showFolder":
      return `opening the folder of ${clean(action.name)}`;
  }
}

/** The message while it goes on. "" where that is quick. */
export function goingText(action: CleanUpAction): string {
  if (action.kind === "stopAsking" || action.kind === "showFolder") return "";
  const words = doingCleanUp(action);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}…`;
}
