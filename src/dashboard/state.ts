import { isDeepStrictEqual } from "node:util";
import { counted } from "../clean-up/worktrees.ts";
import { joined, onLocalhost } from "../commands/context.ts";
import type { Finished } from "../finished.ts";
import { wasIdle } from "../registry.ts";
import type { Script } from "../status.ts";
import type { Checkout, Program, ProjectStatus, StartCommand, Status } from "../types.ts";
import {
  answerCleanUp,
  type CleanUpAction,
  type CleanUpQuestion,
  type CleanUpScreen,
  type CleanUps,
  cleanUpIds,
  cleanUpOf,
  doingCleanUp,
  goingText,
  hasCleanUps,
  isStillAsked,
  openCleanUp,
  pressInCleanUp,
  settleCleanUp,
} from "./clean-up.ts";
import { answerInstall, type InstallAnswer, type InstallOffer, installingText } from "./install.ts";
import type { Key } from "./keys.ts";
import { type Output, openOutput, type Page, scroll } from "./output.ts";
import {
  isCurrent,
  mainName,
  makeMain,
  markCleansUp,
  markForWorktrees,
  markInstalls,
  moveInSetup,
  openSetup,
  type SavedChoice,
  type Setup,
  toggle,
  toSave,
  withScripts,
} from "./setup.ts";
import { clean } from "./text.ts";

export { counted };

export interface StartAction {
  kind: "start";
  checkout: Checkout;
  start: StartCommand & { guessed: boolean };
  /** Its packages have to be installed first. That is the question then, with this answer. */
  install?: InstallOffer;
  answer?: InstallAnswer;
}

/** Stops a program that Portmates didn't start, and starts its project in its place. */
export interface MoveAction {
  kind: "move";
  row: ProgramRow;
  checkout: Checkout;
  start: StartCommand & { guessed: boolean };
}

/** Has a project start when the person logs in, or no longer. */
export interface AutostartAction {
  kind: "setAutostart";
  checkout: Checkout;
  autostart: boolean;
  /** No other project does, so this adds the login item, or removes it. */
  isOnly: boolean;
}

/** Sets the port on which a project turned out to answer, and starts it again if it can. */
export interface PortAction {
  kind: "setPort";
  checkout: Checkout;
  port: number;
  /** Whose port it is: the main checkout's name, for a worktree that follows that one. */
  owner: string;
  /** It is set by now, so all that is left is to start it again. */
  isSet?: true;
}

/** What is asked about: this run, program or command, whatever is selected by the time of the answer. */
export type Question =
  | StartAction
  | { kind: "stopProject"; checkout: Checkout }
  | { kind: "stopProgram"; row: ProgramRow }
  | MoveAction
  | AutostartAction
  | PortAction
  /** `gone`: its folder isn't there. */
  | { kind: "forget"; checkout: Checkout; gone?: true }
  | { kind: "stopAll"; checkouts: Checkout[] }
  | ClearAction
  | CleanUpQuestion
  | Extract<CleanUpAction, { kind: "stopAndClean" | "dropKept" }>;

/** Stops a project that runs and starts it again, as it runs now. */
export interface RestartAction {
  kind: "restart";
  checkout: Checkout;
}

/** Forgets every project whose folder is gone, and every finished worktree. */
export interface ClearAction {
  kind: "clear";
  /** All of them. */
  checkouts: Checkout[];
  /** The ones among these that are finished. */
  finished: Checkout[];
}

/** On which of the selected project's ports plain localhost goes to it, or no longer does. */
export interface PlainChange {
  /** Null: to the list of projects. */
  name: string | null;
  ports: number[];
  /** The projects that lose one of these ports. Missing when none does. */
  from?: string[];
}

export type Action =
  | { kind: "quit" }
  | { kind: "open"; checkout: Checkout }
  | ({ kind: "setDefault" } & PlainChange)
  /** Whether it stays on although nobody uses it. */
  | { kind: "setKeepOn"; checkout: Checkout; keepOn: boolean }
  /** Starts these again as they ran last. */
  | { kind: "resume"; checkouts: Checkout[] }
  | RestartAction
  /** `run` is the one that goes on without what was chosen, or null. */
  | { kind: "saveSetup"; checkout: Checkout; run: Checkout["run"]; choice: SavedChoice }
  | CleanUpAction
  | Question;

export interface Message {
  text: string;
  /** What to run first. It goes behind the text. */
  command?: string;
  error: boolean;
  /** What it is the result of, when that can be over while the message is still there. */
  of?: Action;
  /** Whether the read that is going, or was the last one, began after the message. */
  known?: boolean;
  /** The run or program that such a read showed, from which the message can tell that it ended. */
  seen?: string;
  /** It says that these, which were started, have failed since. */
  failed?: string[];
}

/** The status, with what only the dashboard asks for. */
export interface DashboardStatus extends Status {
  /** The login item is turned off in macOS, so no project starts at login. */
  loginItemOff?: boolean;
  /** The finished worktrees, by name, as far as that is known. Missing: nothing is. */
  finished?: Map<string, Finished>;
  /** How clean-up went, and what it kept. Missing when there is nothing to say. */
  cleanUps?: CleanUps;
}

export interface State {
  /** Null until the first read is done. */
  status: DashboardStatus | null;
  /** Whether the art may still be shown. It is only for the opening, and doesn't come back. */
  opening: boolean;
  /**
   * Whether what a project uses was ever measured. The list then keeps its columns for that, so
   * that nothing moves when a measurement is missing for a moment.
   */
  measured: boolean;
  /** Why the last read failed. */
  problem: string | null;
  /** The id of a row. */
  selected: string | null;
  /** Where that row was, for when it goes. */
  index: number;
  /** Whether all stopped projects are listed, or only the ones used last. */
  showAll: boolean;
  /** The folders of the main checkouts whose stopped worktrees are all listed. */
  unfolded: string[];
  /** What was typed after /, or null outside the search. */
  search: string | null;
  /** The output that covers the list, or null. */
  output: Output | null;
  /** The choice of what starts, which covers the list too, or null. */
  setup: Setup | null;
  /** The screen about clean-up, which covers it as well, or null. */
  cleaning: CleanUpScreen | null;
  question: Question | null;
  message: Message | null;
  /** Ids of actions that haven't finished. The id of a stop holds the exact process. */
  busy: string[];
}

export const initialState: State = {
  status: null,
  opening: true,
  measured: false,
  problem: null,
  selected: null,
  index: 0,
  showAll: false,
  unfolded: [],
  search: null,
  output: null,
  setup: null,
  cleaning: null,
  question: null,
  message: null,
  busy: [],
};

export interface ProjectRow {
  kind: "project";
  id: string;
  project: ProjectStatus;
  /** It is shown below its project, by this name. */
  below?: string;
  /** Of a stopped one: the worktrees that share its line, or among which it is itself. */
  family?: Family;
}

/** The stopped worktrees of one project, which share a line. */
export interface Family {
  /** The folder of their main checkout. */
  dir: string;
  /** What to call that. */
  name: string;
  worktrees: ProjectStatus[];
  /** All of them are listed below that line. */
  isOpen: boolean;
}

/** The line for stopped worktrees whose project isn't stopped, or isn't there. */
export interface FamilyRow {
  kind: "family";
  id: string;
  family: Family;
}

export interface ProgramRow {
  kind: "program";
  id: string;
  /** As in PortHolder, not cleaned. */
  name: string;
  program: Program;
  /** Every public port it holds. */
  ports: number[];
  /** The registered project whose folder it runs in. */
  project?: string;
}

export type Row = ProjectRow | ProgramRow | FamilyRow;

export interface Group {
  title: string;
  rows: Row[];
}

const SEARCH_LIMIT = 100;
/** How many stopped projects are listed without asking, each with its worktrees as one. */
const STOPPED_LISTED = 8;

/** "port 3000", "ports 3000 and 3001" */
export const portWords = (ports: number[]): string =>
  `port${ports.length === 1 ? "" : "s"} ${joined(ports.map(String))}`;

/** The project that has plain localhost on this port, running or not. */
export const plainName = ({ plainLocalhost = [] }: Status, port: number): string | null =>
  plainLocalhost.find((choice) => choice.port === port)?.name ?? null;

const programId = (program: Program): string => `program ${program.pid} ${program.startedAt}`;

const stopId = (checkout: Checkout): string =>
  `stop ${checkout.name} ${checkout.run?.pid} ${checkout.run?.startedAt}`;

/** What is busy while the action goes on: one id, or one for each project it is about. */
export function actionIds(action: Action): string[] {
  switch (action.kind) {
    case "stopProject":
      return [stopId(action.checkout)];
    case "stopAll":
      return action.checkouts.map(stopId);
    case "stopProgram":
      return [action.row.id];
    case "move":
      return [action.row.id, `start ${action.checkout.name}`];
    case "open":
    case "start":
    case "restart":
    case "forget":
    case "saveSetup":
    case "setKeepOn":
    case "setAutostart":
      return [`${action.kind} ${action.checkout.name}`];
    case "setPort": {
      const { name, run } = action.checkout;
      // What runs in a terminal goes on, and is started again there.
      if (!run?.background) return [`${action.kind} ${name}`];
      return [stopId(action.checkout), `start ${name}`];
    }
    case "resume":
      return action.checkouts.map(({ name }) => `start ${name}`);
    case "clear":
      return action.checkouts.map(({ name }) => `forget ${name}`);
    case "cleanUp":
    case "keepAndClean":
    case "stopAndClean":
    case "stopAsking":
    case "bringBack":
    case "dropKept":
    case "showFolder":
      return cleanUpIds(action);
    default:
      return [action.kind];
  }
}

/** Whether a part of it can fail while the rest was done. */
export const canHalfFail = (action: Action): boolean =>
  "checkouts" in action || ["move", "setPort", "restart", "cleanUp"].includes(action.kind);

export const isStopping = (state: State, row: ProjectRow | ProgramRow): boolean =>
  state.busy.includes(row.kind === "program" ? row.id : stopId(row.project.checkout));

/** From the key until a read shows how it went. */
export const isBeingStarted = (state: State, { checkout }: ProjectStatus): boolean =>
  state.busy.includes(`start ${checkout.name}`);

/** From the key until it answers again. */
export const isRestarting = (state: State, project: ProjectStatus): boolean =>
  isRunning(project) &&
  // Then it says that instead, and for how long.
  project.state !== "installing" &&
  (project.restartingSince !== undefined ||
    state.busy.includes(`restart ${project.checkout.name}`));

export const isRunning = ({ state }: ProjectStatus): boolean =>
  state !== "stopped" && state !== "failed";

export const runningProjects = (status: Status): ProjectStatus[] =>
  status.projects.filter(isRunning);

export const stoppedProjects = (status: Status): ProjectStatus[] =>
  status.projects.filter((project) => !isRunning(project));

/** What makes a worktree finished, or null when it isn't, or isn't known to be. */
export const finishedOf = (
  { status }: Pick<State, "status">,
  project: ProjectStatus,
): Finished | null =>
  isRunning(project) || project.gone
    ? null
    : (status?.finished?.get(project.checkout.name) ?? null);

function programRows(status: Status): ProgramRow[] {
  const rows: ProgramRow[] = [];
  for (const { port, holder } of status.ports) {
    if (holder.kind !== "program") continue;
    const id = programId(holder.program);
    const known = rows.find((row) => row.id === id);
    if (known) known.ports.push(port);
    else
      rows.push({
        kind: "program",
        id,
        name: holder.name,
        program: holder.program,
        ports: [port],
        ...(holder.project !== undefined && { project: holder.project }),
      });
  }
  return rows;
}

const projectRow = (project: ProjectStatus): ProjectRow => ({
  kind: "project",
  id: `project ${project.checkout.name}`,
  project,
});

const familyId = (dir: string): string => `worktrees ${dir}`;

/** One line of the stopped projects, with what stands below it. */
interface Entry {
  line: ProjectRow | FamilyRow;
  below: ProjectRow[];
  /** It is there even when it wasn't used for long. */
  isKept: boolean;
}

/**
 * The stopped projects, each on one line with its stopped worktrees, in the order in which any
 * of those was used last. The ones whose folder is gone stand alone: they only wait to be
 * forgotten.
 */
function stoppedEntries(state: State, status: Status): Entry[] {
  const found = new Map<string, ProjectStatus[]>();
  for (const project of stoppedProjects(status)) {
    const { name, dir, mainDir } = project.checkout;
    const key = project.gone ? `gone ${name}` : (mainDir ?? dir);
    found.set(key, [...(found.get(key) ?? []), project]);
  }
  return [...found].map(([dir, members]): Entry => {
    const main = members.find(({ checkout, gone }) => gone || checkout.dir === dir);
    const worktrees = members.filter((member) => member !== main);
    const [first] = worktrees;
    const isSelected = ({ id }: Row) => id === state.selected;
    if (!first) {
      const line = projectRow(main as ProjectStatus);
      const isLogin = line.project.checkout.autostart === true && !line.project.gone;
      return { line, below: [], isKept: isLogin || isSelected(line) };
    }
    const isOpen = state.unfolded.includes(dir);
    const name = main?.checkout.name ?? mainName(first.checkout, status);
    const family: Family = { dir, name, worktrees, isOpen };
    const line: Entry["line"] = main
      ? { ...projectRow(main), family }
      : { kind: "family", id: familyId(dir), family };
    const isWanted = (row: ProjectRow) =>
      isSelected(row) ||
      row.project.checkout.autostart === true ||
      isBeingStarted(state, row.project);
    const all = worktrees.map((project) => ({
      ...projectRow(project),
      below: shortName(project.checkout.name, name),
      family,
    }));
    const isKept =
      isSelected(line) || main?.checkout.autostart === true || all.some((row) => isWanted(row));
    return { line, below: isOpen ? all : all.filter(isWanted), isKept };
  });
}

/** What a worktree is called below its project. */
export const shortName = (name: string, main: string): string =>
  name.startsWith(`${main}-`) ? name.slice(main.length + 1) : name;

const isGoneEntry = ({ line }: Entry): boolean =>
  line.kind === "project" && line.project.gone === true;

/**
 * The ones used last, and those that are kept: the selected one, which a search may have found
 * further down, and what starts at login. The ones whose folder is gone have a line of their
 * own instead.
 */
function listedStopped(state: State, status: Status): Entry[] {
  let recent = 0;
  return stoppedEntries(state, status).filter((entry) => {
    if (state.showAll) return true;
    if (isGoneEntry(entry)) return entry.isKept;
    recent += 1;
    return entry.isKept || recent <= STOPPED_LISTED;
  });
}

/** The ones whose folder is gone and that aren't listed. */
export function hiddenGone(state: State, status: Status): Checkout[] {
  if (state.showAll) return [];
  return stoppedProjects(status)
    .filter((project) => project.gone && projectRow(project).id !== state.selected)
    .map(({ checkout }) => checkout);
}

/** Puts running worktrees below their project when that runs too, where the first of them was. */
function families(rows: ProjectRow[]): ProjectRow[] {
  const mains = new Map(rows.map(({ project }) => [project.checkout.dir, project.checkout.name]));
  const found = new Map<string, ProjectRow[]>();
  for (const row of rows) {
    const { name, dir, mainDir } = row.project.checkout;
    const main = mainDir === undefined || mainDir === dir ? undefined : mains.get(mainDir);
    const key = main === undefined ? dir : (mainDir as string);
    const family = found.get(key) ?? [];
    found.set(key, family);
    if (main === undefined) family.unshift(row);
    else family.push({ ...row, below: shortName(name, main) });
  }
  return [...found.values()].flat();
}

/** How many lines of stopped projects aren't listed, besides the ones whose folder is gone. */
export function moreStopped(state: State, status: Status): number {
  const count = (entries: Entry[]) => entries.filter((entry) => !isGoneEntry(entry)).length;
  return count(stoppedEntries(state, status)) - count(listedStopped(state, status));
}

/** Whether there is a difference between listing all stopped projects and only some. */
function canToggleStopped(state: State, status: Status): boolean {
  const selected = state.showAll ? null : state.selected;
  const few = listedStopped({ ...state, showAll: false, selected }, status);
  return few.length < stoppedEntries(state, status).length;
}

/** What the search looks for: names have no spaces or capitals. */
export const searchTerm = (search: string): string => search.trim().toLowerCase();

/** The list as it is shown now. */
export function groups(state: State): Group[] {
  const { status, search } = state;
  if (!status) return [];
  if (search !== null) {
    const found = status.projects.filter(({ checkout }) =>
      checkout.name.toLowerCase().includes(searchTerm(search)),
    );
    return [{ title: "Projects", rows: found.map(projectRow) }].filter(hasRows);
  }
  return [
    { title: "Running", rows: families(runningProjects(status).map(projectRow)) },
    { title: "Started outside Portmates", rows: programRows(status) },
    {
      title: "Stopped",
      rows: listedStopped(state, status).flatMap(({ line, below }) => [line, ...below]),
    },
  ].filter(hasRows);
}

const hasRows = (group: Group): boolean => group.rows.length > 0;

const rowsOf = (state: State): Row[] => groups(state).flatMap((group) => group.rows);

export const selectedRow = (state: State): Row | null =>
  rowsOf(state).find((row) => row.id === state.selected) ?? null;

/** Keeps the selection on its row. When that went, the one that took its place. */
function settle(before: State): State {
  const state = before.selected === null ? { ...before, selected: firstSelected(before) } : before;
  const rows = rowsOf(state);
  let found = rows.findIndex((row) => row.id === state.selected);
  // Worktrees have another line once their project stops or starts.
  if (found < 0) {
    found = rows.findIndex(
      (row) =>
        row.kind !== "program" &&
        row.family !== undefined &&
        familyId(row.family.dir) === state.selected,
    );
  }
  // An empty list can fill again, when a letter of the search is taken back.
  if (rows.length === 0) return state;
  const index = found >= 0 ? found : Math.min(state.index, rows.length - 1);
  return select(state, rows[index]);
}

/**
 * At first a project, so that enter does something: the first running one, or else the one
 * that was used last. Not a program from outside, which may be above those.
 */
function firstSelected(state: State): string | null {
  const { status } = state;
  const last = status?.projects.find((project) => !isRunning(project) && !project.gone);
  const isIdle = status !== null && runningProjects(status).length === 0;
  // It can be a worktree, which is listed once it is selected.
  if (isIdle && last && state.search === null) return projectRow(last).id;
  const rows = rowsOf(state);
  const first = rows.find((row) => row.kind === "project" && (!isIdle || row.project === last));
  return (first ?? rows[0])?.id ?? null;
}

/** Selects this row. What is listed can depend on it, so its place is looked up after that. */
function select(state: State, row: Row | undefined): State {
  if (!row) return state;
  const next = row.id === state.selected ? state : { ...state, selected: row.id };
  const index = rowsOf(next).findIndex(({ id }) => id === row.id);
  return index === next.index ? next : { ...next, index };
}

/** What the keys do now. The screen shows these, and any other key does nothing. */
export interface Choices {
  open: Checkout | null;
  start: StartAction | null;
  output: Checkout | null;
  stop: Question | null;
  move: MoveAction | null;
  /** What it would be from then on. */
  keepOn: { checkout: Checkout; keepOn: boolean } | null;
  /** Null as the name: gives plain localhost up. */
  setDefault: PlainChange | null;
  autostart: AutostartAction | null;
  setPort: PortAction | null;
  forget: Question | null;
  /** The project whose setup can be opened. */
  setup: Checkout | null;
  stopAll: Question | null;
  /**
   * On a project with finished worktrees: cleans those up. Elsewhere it is about forgetting all
   * finished and gone ones. A single gone one has the question that f asks there.
   */
  clear: Question | null;
  /** Whether there is anything on the screen about clean-up. */
  cleanedUp: boolean;
  /** The family whose worktrees can all be listed, or no longer. */
  unfold: Family | null;
  fold: Family | null;
  resume: { kind: "resume"; checkouts: Checkout[] } | null;
  restart: RestartAction | null;
  search: boolean;
  toggleStopped: boolean;
}

const isFree = ({ busy }: State, action: Action): boolean =>
  !actionIds(action).some((id) => busy.includes(id));

/** The projects that run and aren't being stopped already. */
const stoppable = (state: State, status: Status): Checkout[] =>
  runningProjects(status)
    .map(({ checkout }) => checkout)
    .filter((checkout) => !state.busy.includes(stopId(checkout)));

/** The ones that can only be forgotten, listed or not. */
const goneOnes = (state: State, status: Status): Checkout[] =>
  stoppedProjects(status)
    .filter(({ checkout, gone }) => gone && !state.busy.includes(`forget ${checkout.name}`))
    .map(({ checkout }) => checkout);

/** The finished worktrees, listed or not. */
const finishedOnes = (state: State, status: Status): Checkout[] =>
  stoppedProjects(status)
    .filter(
      (project) =>
        finishedOf({ status }, project) !== null &&
        !state.busy.includes(`forget ${project.checkout.name}`) &&
        !isBeingStarted(state, project),
    )
    .map(({ checkout }) => checkout);

/** The project of a program from outside, when it can run through Portmates instead. */
function movable(state: State, status: Status, row: ProgramRow): MoveAction | null {
  const project = status.projects.find(({ checkout }) => checkout.name === row.project);
  if (!project?.start || project.gone || isRunning(project)) return null;
  const { checkout, start } = project;
  const isBusy = ["start", "forget", "saveSetup"].some((kind) =>
    state.busy.includes(`${kind} ${checkout.name}`),
  );
  return isBusy ? null : { kind: "move", row, checkout, start };
}

/** Whether it is stopped when nobody uses it can be chosen where the screen says something about that. */
function keepable(status: Status, project: ProjectStatus): Choices["keepOn"] {
  const { checkout, gone, wrongPort, unusedSince } = project;
  // One that starts at login stays on because of that.
  if (!status.idleHours || gone || wrongPort || checkout.autostart) return null;
  const keepOn = checkout.keepOn !== true;
  const isSaid = isRunning(project)
    ? checkout.run?.background === true && (!keepOn || unusedSince !== undefined)
    : wasIdle(checkout);
  return isSaid ? { checkout, keepOn } : null;
}

/** Starting at login needs a command that is known for sure, since nobody can be asked then. */
function autostartable(status: Status, project: ProjectStatus): AutostartAction | null {
  const { checkout, start, gone, wrongPort } = project;
  const { setup, lastRun } = checkout;
  if (gone) return null;
  const isKnown = isRunning(project)
    ? (setup?.start ?? lastRun) !== undefined
    : start?.guessed === false;
  const autostart = !checkout.autostart;
  if (autostart && (!isKnown || wrongPort)) return null;
  const isOnly = !status.projects.some(
    (other) => other.checkout.autostart && other.checkout.name !== checkout.name,
  );
  return { kind: "setAutostart", checkout, autostart, isOnly };
}

/** What puts its port right, when that is sure and nothing has to be written in a file. */
function portToSet({ checkout, wrongPort }: ProjectStatus): PortAction | null {
  if (!wrongPort) return null;
  const { choose, found, isGuess, isSet } = wrongPort;
  const port = wrongPort.usual ?? found[0];
  if (isSet && port !== undefined) {
    // From here only a run in the background can be started again.
    if (!checkout.run?.background) return null;
    return { kind: "setPort", checkout, port, owner: checkout.name, isSet };
  }
  if (!choose || isGuess) return null;
  return { kind: "setPort", checkout, port: choose.port, owner: choose.name };
}

function resumable(state: State, status: Status): Choices["resume"] {
  const names = new Set(status.resume);
  // What starts at login runs by itself, so somebody can still have come back just now.
  const isBack = runningProjects(status).every(({ checkout }) => checkout.autostart);
  if (names.size === 0 || !isBack) return null;
  const waiting = status.projects.filter(({ checkout }) => names.has(checkout.name));
  // While one of them is on its way, the next read says what is left.
  if (waiting.length === 0 || waiting.some((project) => isBeingStarted(state, project)))
    return null;
  return { kind: "resume", checkouts: waiting.map(({ checkout }) => checkout) };
}

export function choices(state: State): Choices {
  const row = selectedRow(state);
  const { status } = state;
  const free = (action: Action) => isFree(state, action);
  const found: Choices = {
    open: null,
    start: null,
    output: null,
    stop: null,
    move: null,
    keepOn: null,
    setDefault: null,
    autostart: null,
    setPort: null,
    forget: null,
    setup: null,
    stopAll: null,
    clear: null,
    cleanedUp: status !== null && hasCleanUps(status),
    unfold: null,
    fold: null,
    resume: status && resumable(state, status),
    restart: null,
    search: status !== null && status.projects.length > 0,
    toggleStopped: status !== null && canToggleStopped(state, status),
  };
  if (!status) return found;
  const lost = goneOnes(state, status);
  const finished = finishedOnes(state, status);
  const [first] = lost;
  if (finished.length > 0 || lost.length > 1) {
    found.clear = { kind: "clear", checkouts: [...finished, ...lost], finished };
  } else if (first && row?.id !== `project ${first.name}`) {
    found.clear = { kind: "forget", checkout: first, gone: true };
  }
  if (!row) return found;
  const project = projectOf(row, status);
  const own = project && cleanUpOf(status, project, finished);
  if (own) found.clear = own;
  const running = stoppable(state, status);
  if (running.length > 1) found.stopAll = { kind: "stopAll", checkouts: running };
  if (row.kind === "program") {
    if (isStopping(state, row)) return found;
    found.stop = { kind: "stopProgram", row };
    found.move = movable(state, status, row);
    return found;
  }
  // The search has a line for each of them already.
  if (row.family && state.search === null) {
    const { family } = row;
    if (!family.isOpen && hasFolded(state, family)) found.unfold = family;
    // One can be in sight only because it is selected, and then goes back with the others.
    const goesBack =
      row.kind === "project" &&
      row.below !== undefined &&
      !row.project.checkout.autostart &&
      !isBeingStarted(state, row.project);
    if (family.isOpen || goesBack) found.fold = family;
  }
  if (row.kind === "family") return found;
  if (row.project.state === "installing") {
    // Until its command starts there is nothing else to do with it.
    if (row.project.hasOutput) found.output = row.project.checkout;
    if (!isStopping(state, row)) {
      found.stop = { kind: "stopProject", checkout: row.project.checkout };
    }
    return found;
  }
  const { checkout, start, hasOutput, gone, wrongPort } = row.project;
  const isSaving = state.busy.includes(`saveSetup ${checkout.name}`);
  if (hasOutput) found.output = checkout;
  if (isRestarting(state, row.project)) {
    if (!isStopping(state, row)) found.stop = { kind: "stopProject", checkout };
    return found;
  }
  if (!gone && !isSaving) found.setup = checkout;
  if (isStopping(state, row) || isBeingStarted(state, row.project)) return found;
  const keep = keepable(status, row.project);
  if (keep && free({ kind: "setKeepOn", ...keep })) found.keepOn = keep;
  const login = autostartable(status, row.project);
  if (login && !isSaving && free(login)) found.autostart = login;

  if (!isRunning(row.project)) {
    const forget: Question = { kind: "forget", checkout, ...(gone && { gone }) };
    if (!free(forget)) return found;
    found.forget = forget;
    // What it starts with is only known again once a choice was saved and read.
    if (start && !gone && !isSaving) found.start = { kind: "start", checkout, start };
    return found;
  }
  // Until it answers, its window would have nothing to show, and nor would plain localhost.
  const leadsNowhere = wrongPort?.expected.length === checkout.ports.length;
  if (row.project.state !== "starting" && !leadsNowhere) found.open = checkout;
  found.stop = { kind: "stopProject", checkout };
  found.restart = { kind: "restart", checkout };
  const right = portToSet(row.project);
  if (right && free(right)) found.setPort = right;
  const ports = checkout.ports.map(({ publicPort }) => publicPort);
  const plain = ports.filter((port) => plainName(status, port) === checkout.name);
  if (leadsNowhere && plain.length === 0) return found;
  const name = leadsNowhere || plain.length === ports.length ? null : checkout.name;
  const change: PlainChange = { name, ports: name === null ? plain : ports };
  if (name !== null) {
    const before = ports.map((port) => plainName(status, port));
    const from = before.filter((other) => other !== null && other !== name) as string[];
    if (from.length > 0) change.from = [...new Set(from)];
  }
  if (free({ kind: "setDefault", ...change })) found.setDefault = change;
  return found;
}

/** The main checkout of what is selected: its folder, and what to call it. */
function projectOf(row: Row, status: Status): { dir: string; name: string } | null {
  if (row.kind === "program") return null;
  if (row.kind === "family") return row.family;
  const { checkout } = row.project;
  if (checkout.mainDir === undefined) return checkout;
  return { dir: checkout.mainDir, name: mainName(checkout, status) };
}

/** Whether any of these isn't listed. */
function hasFolded(state: State, { worktrees }: Family): boolean {
  const listed = new Set(rowsOf(state).map(({ id }) => id));
  return worktrees.some((project) => !listed.has(projectRow(project).id));
}

export interface Step {
  state: State;
  action: Action | null;
}

/** The effect of one key. `page` is the part of the screen that shows output. */
export function press(before: State, key: Key, page: Page): Step {
  const only = (state: State): Step => ({ state, action: null });
  if (key.kind === "interrupt") return { state: before, action: { kind: "quit" } };
  // Pasted text is only for the search. Anywhere else, letters in it would be keys.
  if (key.kind === "paste" && (before.search === null || before.question)) return only(before);

  const state: State = before.message ? { ...before, message: null } : before;
  const letter = key.kind === "text" ? key.text : null;

  if (state.question) {
    if (key.kind === "escape" || letter === "n") return only({ ...state, question: null });
    if (state.question.kind === "start" && state.question.install) {
      const answered = answerInstall(state.question, letter);
      return answered ? begin({ ...state, question: null }, answered) : only(state);
    }
    if (state.question.kind === "cleanUp") {
      const answered = answerCleanUp(state.question, letter);
      return answered ? begin({ ...state, question: null }, answered) : only(state);
    }
    if (letter !== "y") return only(state);
    return begin({ ...state, question: null }, state.question);
  }
  if (state.output) return pressInOutput(state, state.output, key, page);
  if (state.setup) return pressInSetup(state, state.setup, key);
  if (state.cleaning) return pressInCleanUp(state, key, begin);
  if (key.kind === "up") return only(move(state, -1));
  if (key.kind === "down") return only(move(state, 1));
  const found = choices(state);
  const { open, start, output, stop, setDefault, search, toggleStopped } = found;
  const ask = (question: Question | null) => only(question ? { ...state, question } : state);
  if (key.kind === "enter") {
    if (found.setPort) return ask(found.setPort);
    // Only a command that ran before is started without a question.
    if (start)
      return start.start.guessed ? only({ ...state, question: start }) : begin(state, start);
    if (!open || state.busy.includes(`open ${open.name}`)) {
      return only(state);
    }
    return begin(state, { kind: "open", checkout: open });
  }

  if (key.kind === "right" && found.unfold) {
    return only(settle({ ...state, unfolded: [...state.unfolded, found.unfold.dir] }));
  }
  if (key.kind === "left" && found.fold) return only(fold(state, found.fold));

  if (state.search !== null) {
    if (key.kind === "escape") return only(settle({ ...state, search: null }));
    if (key.kind === "backspace") {
      return only(settle({ ...state, search: [...state.search].slice(0, -1).join("") }));
    }
    if (key.kind !== "text" && key.kind !== "paste") return only(state);
    const text = key.text.replace(/\p{Cc}/gu, "");
    const typed = [...(state.search + clean(text))].slice(0, SEARCH_LIMIT).join("");
    // The best match is the first one, unless the selected project still matches.
    return only(settle({ ...state, search: typed, index: 0 }));
  }

  switch (letter) {
    case "k":
      return only(move(state, -1));
    case "j":
      return only(move(state, 1));
    case "x":
      return ask(stop);
    case "X":
      return ask(found.stopAll);
    case "m":
      return ask(found.move);
    case "i":
      return found.keepOn ? begin(state, { kind: "setKeepOn", ...found.keepOn }) : only(state);
    case "l": {
      const { autostart } = found;
      // The first one adds something to macOS. After that it is as easy to undo as to do.
      if (autostart?.autostart && autostart.isOnly) return ask(autostart);
      return autostart ? begin(state, autostart) : only(state);
    }
    case "o":
      return only(output === null ? state : { ...state, output: openOutput(output) });
    case "f":
      return ask(found.forget);
    case "c":
      return ask(found.clear);
    case "v":
      return only(found.cleanedUp ? openCleanUp(state) : state);
    case "e":
      return only(found.setup ? { ...state, setup: openSetup(found.setup) } : state);
    case "r":
      return found.resume ? begin(state, found.resume) : only(state);
    case "R":
      return found.restart ? begin(state, found.restart) : only(state);
    case "u":
      return setDefault ? begin(state, { kind: "setDefault", ...setDefault }) : only(state);
    case "/":
      return only(search ? settle({ ...state, search: "", index: 0 }) : state);
    case "s":
      return only(toggleStopped ? settle({ ...state, showAll: !state.showAll }) : state);
    case "q":
      return { state, action: { kind: "quit" } };
    default:
      return only(state);
  }
}

function pressInOutput(state: State, output: Output, key: Key, page: Page): Step {
  const letter = key.kind === "text" ? key.text : null;
  if (letter === "q") return { state, action: { kind: "quit" } };
  if (key.kind === "escape" || letter === "o") {
    return { state: { ...state, output: null }, action: null };
  }
  let by = 0;
  if (key.kind === "up" || letter === "k") by = -1;
  if (key.kind === "down" || letter === "j") by = 1;
  // One row stays, to find the place again.
  if (key.kind === "pageUp") by = 1 - page.rows;
  if (key.kind === "pageDown") by = page.rows - 1;
  return {
    state: by === 0 ? state : { ...state, output: scroll(output, by, page) },
    action: null,
  };
}

function pressInSetup(state: State, setup: Setup, key: Key): Step {
  const letter = key.kind === "text" ? key.text : null;
  const only = (next: Setup | null): Step => ({ state: { ...state, setup: next }, action: null });
  if (key.kind === "escape") return only(null);
  const { checkout, choice } = setup;
  if (choice && key.kind === "enter") {
    const now = state.status?.projects.find((project) => project.checkout.name === checkout.name);
    const run = now && isRunning(now) ? now.checkout.run : null;
    const action: Action = { kind: "saveSetup", checkout, run, choice: toSave(choice) };
    return begin({ ...state, setup: null }, action);
  }
  if (key.kind === "up" || letter === "k") return only(moveInSetup(setup, -1));
  if (key.kind === "down" || letter === "j") return only(moveInSetup(setup, 1));
  if (letter === "m") return only(makeMain(setup));
  if (letter === " ") return only(toggle(setup));
  if (letter === "w") return only(markForWorktrees(setup));
  if (letter === "i") return only(markInstalls(setup));
  if (letter === "c") return only(markCleansUp(setup));
  return { state, action: null };
}

/** The state once the scripts for the setup that was opened are known. */
export function withSetup(state: State, scripts: Script[], install: string[] | null = null): State {
  if (!state.setup || !state.status) return state;
  const { name } = state.setup.checkout;
  if (scripts.length > 0) {
    const setup = withScripts(state.setup, scripts, state.status, install);
    return setup ? { ...state, setup } : { ...state, setup, message: unsaved(name) };
  }
  const text =
    `${clean(name)} has no package.json with scripts to choose from. ` +
    "Start it once with: portmates run -- <command>. Portmates remembers that.";
  return { ...state, setup: null, message: { text, error: false } };
}

const unsaved = (name: string): Message => ({
  text: `${clean(name)} changed in the meantime, so nothing was saved.`,
  error: false,
});

/**
 * The effect of keys that arrived together. In a terminal that doesn't mark
 * pasted text, that is what a paste looks like, so it can't do harm: letters
 * don't answer a question that opened just now and wasn't seen, an enter among
 * letters starts or saves nothing, and neither do the letters below.
 */
export function pressAll(
  before: State,
  keys: Key[],
  page: Page,
): { state: State; actions: Action[] } {
  let state = before;
  const actions: Action[] = [];
  const letters = keys.filter((key) => key.kind === "text").length;
  for (const key of keys) {
    if (state.question && state.question !== before.question && key.kind === "text") continue;
    if (letters > 1 && key.kind === "text" && isDeliberate(key.text, state)) continue;
    const { start, setPort } = choices(state);
    const acts = state.setup !== null || start !== null || setPort !== null;
    if (key.kind === "enter" && letters > 0 && !state.question && acts) continue;
    const step = press(state, key, page);
    state = step.state;
    if (step.action) actions.push(step.action);
  }
  return { state, actions };
}

/** Whether this letter is a key that only counts when it was pressed on its own. */
function isDeliberate(letter: string, state: State): boolean {
  const { question, output, setup, cleaning, search } = state;
  if (question || output) return false;
  if (setup) return "mwic ".includes(letter);
  if (cleaning) return "cxnro".includes(letter);
  return search === null && "rRceXmil".includes(letter);
}

function move(state: State, by: number): State {
  const rows = rowsOf(state);
  return select(state, rows[Math.max(0, Math.min(rows.length - 1, state.index + by))]);
}

/** Leaves one line of them, and selects that. */
function fold(state: State, { dir }: Family): State {
  const folded = { ...state, unfolded: state.unfolded.filter((other) => other !== dir) };
  const line = rowsOf(state).find((row) =>
    row.kind === "family" ? row.family.dir === dir : row.kind === "project" && isLineOf(row, dir),
  );
  return select(folded, line);
}

const isLineOf = ({ family, below }: ProjectRow, dir: string): boolean =>
  family?.dir === dir && below === undefined;

const CLEAN_UPS = [
  "cleanUp",
  "keepAndClean",
  "stopAndClean",
  "stopAsking",
  "bringBack",
  "dropKept",
  "showFolder",
];

export const isCleanUp = (action: Action): action is CleanUpAction =>
  CLEAN_UPS.includes(action.kind);

function begin(state: State, action: Action): Step {
  const started = { ...state, busy: [...state.busy, ...actionIds(action)] };
  let text = "";
  if (action.kind === "open") text = `Opening ${clean(action.checkout.name)}…`;
  // It asks the person's shell, which can take a while.
  if (action.kind === "setAutostart" && action.autostart) {
    text = `Checking whether ${clean(action.checkout.name)} can start when you log in…`;
  }
  if (isCleanUp(action)) text = goingText(action);
  return { state: text ? { ...started, message: { text, error: false } } : started, action };
}

/** From here on, a read can tell whether the message is still true. An earlier one can't. */
export const withReadBegun = (state: State): State =>
  state.message && !state.message.known
    ? { ...state, message: { ...state.message, known: true } }
    : state;

/**
 * The state after a read. `settled` are the actions that had finished before the
 * read began: from now on the status itself says how those ended.
 */
export function withStatus(before: State, status: DashboardStatus, settled: string[] = []): State {
  const state: State = {
    ...before,
    status,
    measured: before.measured || status.projects.some(({ usage }) => usage !== undefined),
    problem: null,
    busy: before.busy.filter((id) => !settled.includes(id)),
  };
  const { question, setup } = state;
  if (question && !stillThere(question, state, status)) {
    const text = `${changed(question)} in the meantime, so nothing was ${OUTCOME[question.kind]}.`;
    state.question = null;
    state.message = { text, error: false };
  } else if (setup && !isCurrent(setup, status)) {
    state.setup = null;
    state.message = unsaved(setup.checkout.name);
  } else if (state.message?.known) state.message = stillTrue(state.message, status);
  // The program that was selected makes place for its project, often before that is up.
  const left = before.status && programRows(before.status).find(({ id }) => id === state.selected);
  if (left?.project !== undefined && before.busy.includes(`start ${left.project}`)) {
    if (!programRows(status).some(({ id }) => id === left.id)) {
      state.selected = `project ${left.project}`;
    }
  }
  const next = settleCleanUp(settle(state));
  const { message } = next;
  if (!message?.failed) return next;
  // Written last, since what to press depends on what is selected by now.
  return { ...next, message: { ...message, text: failedText(next, message.failed, message.of) } };
}

function changed(question: Question): string {
  switch (question.kind) {
    case "stopAll":
      return "Another project started or one ended";
    case "clear":
      return question.finished.length > 0
        ? "Something about these projects changed"
        : "Which folders are gone changed";
    case "stopProgram":
      return `${clean(question.row.name)} ended or changed`;
    case "cleanUp":
      return `Something about the worktrees of ${clean(question.name)} changed`;
    case "stopAndClean":
      return `${clean(question.needs.name)} changed`;
    case "dropKept":
      return "That changed";
    default:
      return `${clean(question.checkout.name)} ended or changed`;
  }
}

const runId = ({ run }: Pick<Checkout, "run">): string => `${run?.pid} ${run?.startedAt}`;

/** The message, or null when this status shows that it no longer holds. */
function stillTrue(message: Message, status: Status): Message | null {
  const { of: action, error, seen } = message;
  const find = (name: string) => status.projects.find(({ checkout }) => checkout.name === name);
  const runs = (name: string) => {
    const project = find(name);
    return project && isRunning(project) ? runId(project.checkout) : null;
  };
  /** An error about something that was there, like advice to end it, until that is gone. */
  const whileThere = (id: string | null) => {
    if (id !== null) return { ...message, seen: id };
    return seen === undefined ? message : null;
  };

  /** An error about several projects, until anything about those is different. */
  const whileSame = (names: string[]) => {
    const now = names.map((name) => (find(name) ? `${name} ${runs(name)}` : "")).join("\n");
    return seen === undefined || seen === now ? { ...message, seen: now } : null;
  };
  const names = action && "checkouts" in action ? action.checkouts.map(({ name }) => name) : [];

  switch (action?.kind) {
    case "start":
    case "restart":
    case "move":
    case "setPort":
    case "resume": {
      if (error && !message.failed && action.kind === "resume") return whileSame(names);
      if (action.kind === "setPort") {
        const { name, run } = action.checkout;
        if (error && !message.failed) return whileSame([name]);
        // In a terminal it goes on as it is, until somebody does what the message says.
        if (!run?.background) return runs(name) === runId(action.checkout) ? message : null;
      }
      if (error && action.kind === "move") {
        const { id } = action.row;
        // It is still there, so the message is about why it couldn't be stopped.
        if (seen === id || programRows(status).some((row) => row.id === id)) {
          return whileThere(programRows(status).some((row) => row.id === id) ? id : null);
        }
      }
      const started = action.kind === "resume" ? names : [action.checkout.name];
      const running = started.map(runs);
      const failed = started.filter((name) => find(name)?.state === "failed");
      if (message.failed) return failed.length > 0 ? { ...message, failed } : null;
      // That it runs matters less than that it can't be reached, and takes the room for it.
      if (!error && started.some((name) => find(name)?.wrongPort)) return null;
      // Another run isn't the one that was started, and may be in a terminal.
      if (!running.includes(null)) {
        const now = running.join("\n");
        const projects = started.flatMap((name) => find(name) ?? []);
        const text = error ? message.text : (installingText(projects) ?? done(action));
        return seen === undefined || seen === now ? { ...message, text, seen: now } : null;
      }
      // It never ran, and the message is the reason.
      if (error && seen === undefined) return message;
      return failed.length > 0 ? { ...message, error: true, failed } : null;
    }
    case "stopAll":
      if (error) return whileSame(names);
      // It says that they can be started again together, which is only so while nothing runs.
      return runningProjects(status).length === 0 ? message : null;
    case "clear":
      if (error) return whileSame(names);
      return names.some(find) ? null : message;
    case "saveSetup": {
      if (error) return message;
      // It may say that this applies at the next start, which that would have been.
      return runs(action.checkout.name) === (action.run && runId(action)) ? message : null;
    }
    case "stopProject": {
      const run = runs(action.checkout.name);
      if (error) return whileThere(run === runId(action.checkout) ? run : null);
      return run === null ? message : null;
    }
    case "stopProgram": {
      const { id, name, ports } = action.row;
      if (error) return whileThere(programRows(status).some((row) => row.id === id) ? id : null);
      const isBack = status.ports.some(
        ({ port, holder }) =>
          ports.includes(port) && holder.kind === "program" && holder.name === name,
      );
      return isBack ? null : message;
    }
    case "forget":
      if (error) return whileThere(runs(action.checkout.name));
      return find(action.checkout.name) ? null : message;
    case "setKeepOn": {
      if (error) return message;
      const project = find(action.checkout.name);
      const isKept = project?.checkout.keepOn === true;
      return project && isKept === action.keepOn ? message : null;
    }
    case "setAutostart": {
      if (error) return message;
      const project = find(action.checkout.name);
      const starts = project?.checkout.autostart === true;
      return project && starts === action.autostart ? message : null;
    }
    case "setDefault": {
      if (error) return message;
      const { name, ports } = action;
      const holds =
        ports.every((port) => plainName(status, port) === name) &&
        (name === null || runs(name) !== null);
      return holds ? message : null;
    }
    default:
      return message;
  }
}

function failedText(state: State, names: string[], action?: Action): string {
  const all = joined(names.map(clean));
  const text =
    action?.kind === "move"
      ? `${all} was stopped and started through Portmates, but then ended with an error.`
      : `${all} ended with an error.`;
  const [name = "", ...others] = names;
  if (others.length > 0) return `${text} Their output says why.`;
  const project = state.status?.projects.find(({ checkout }) => checkout.name === name);
  if (!project?.hasOutput || state.output?.checkout.name === name) return text;
  // There, o is a letter, goes back or does nothing.
  if (state.search !== null || state.output || state.question || state.setup || state.cleaning)
    return `${text} Its output says why.`;
  const isSelected = state.selected === projectRow(project).id;
  return `${text} ${isSelected ? "Press" : "Select it and press"} o to see why.`;
}

const OUTCOME = {
  start: "started",
  stopProject: "stopped",
  stopProgram: "stopped",
  stopAll: "stopped",
  move: "moved",
  setAutostart: "changed",
  setPort: "changed",
  forget: "forgotten",
  clear: "forgotten",
  cleanUp: "cleaned up",
  stopAndClean: "stopped",
  dropKept: "deleted",
};

function stillThere(question: Question, state: State, status: Status): boolean {
  if (question.kind === "stopAll") {
    const ids = (checkouts: Checkout[]) => checkouts.map(stopId).sort();
    return isDeepStrictEqual(ids(stoppable(state, status)), ids(question.checkouts));
  }
  if (question.kind === "clear") {
    const ids = (checkouts: Checkout[]) => checkouts.map(({ name, dir }) => `${name} ${dir}`);
    const { checkouts, finished } = question;
    const gone = checkouts.filter((checkout) => !finished.includes(checkout));
    // Others that turn out to be finished meanwhile aren't in the question, and stay.
    const still = new Set(ids(finishedOnes(state, status)));
    return (
      isDeepStrictEqual(ids(goneOnes(state, status)).sort(), ids(gone).sort()) &&
      ids(finished).every((id) => still.has(id))
    );
  }
  if (isCleanUp(question)) return isStillAsked(question, status, finishedOnes(state, status));
  if (question.kind === "stopProgram" || question.kind === "move") {
    const { id, ports } = question.row;
    const row = programRows(status).find((other) => other.id === id);
    if (!row || !ports.every((port) => row.ports.includes(port))) return false;
    if (question.kind === "stopProgram") return true;
    const { name, dir } = question.checkout;
    const now = movable(state, status, row);
    return (
      now?.checkout.name === name &&
      now.checkout.dir === dir &&
      isDeepStrictEqual(now.start, question.start)
    );
  }
  const { name, dir, run } = question.checkout;
  const now = status.projects.find((project) => project.checkout.name === name);
  if (!now || now.checkout.dir !== dir) return false;
  if (question.kind === "setAutostart") {
    const { autostart, isOnly } = question;
    const change = autostartable(status, now);
    return change?.autostart === autostart && change.isOnly === isOnly;
  }
  if (question.kind === "forget") return !isRunning(now) && now.gone === question.gone;
  if (question.kind === "start") {
    return !isRunning(now) && isDeepStrictEqual(now.start, question.start);
  }
  if (question.kind === "setPort") {
    const change = portToSet(now);
    if (change?.port !== question.port || change.owner !== question.owner) return false;
    if (change.isSet !== question.isSet) return false;
  }
  // Then its run changes, and it is about whichever there is.
  if (question.kind === "stopProject" && now.restartingSince !== undefined) return true;
  const current = now.checkout.run;
  return isRunning(now) && current?.pid === run?.pid && current?.startedAt === run?.startedAt;
}

/**
 * The state after an action. `error` is why it failed, or null, and `command` what to run
 * first. `problems` are what to say about it although it was done.
 */
export function withResult(
  state: State,
  action: Action,
  error: string | null,
  command?: string,
  problems: string[] = [],
): State {
  const message: Message = error
    ? { text: error, error: true, of: action, ...(command !== undefined && { command }) }
    : { text: [done(action), ...problems].filter(Boolean).join("\n"), error: false, of: action };
  // Until the next read the list still shows how it was, so the action isn't over for it:
  // what was stopped would look alive again, and `u` would do the opposite. Of several, some
  // may have worked.
  if ((!error || canHalfFail(action)) && action.kind !== "open") return { ...state, message };
  const ids = actionIds(action);
  return { ...state, message, busy: state.busy.filter((id) => !ids.includes(id)) };
}

/** What still goes on after quitting: "Stopping shop and opening bakery…" */
export function goingOn(actions: Action[]): string {
  const words = joined(actions.map(doing));
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}…`;
}

function doing(action: Action): string {
  switch (action.kind) {
    case "open":
      return `opening ${clean(action.checkout.name)}`;
    case "start":
      return `starting ${clean(action.checkout.name)}`;
    case "restart":
      return `restarting ${clean(action.checkout.name)}`;
    case "stopProject":
      return `stopping ${clean(action.checkout.name)}`;
    case "stopProgram":
      return `stopping ${clean(action.row.name)}`;
    case "move":
      return `moving ${clean(action.checkout.name)} to Portmates`;
    case "setKeepOn":
      return `changing whether ${clean(action.checkout.name)} stays on`;
    case "setAutostart":
      return `changing whether ${clean(action.checkout.name)} starts when you log in`;
    case "setPort":
      return `setting the port of ${clean(action.owner)}`;
    case "stopAll":
      return `stopping ${allOf(action.checkouts)} projects`;
    case "resume":
      return `starting ${countOf(action.checkouts)}`;
    case "clear":
      return `forgetting ${whatIsCleared(action)}`;
    case "saveSetup":
      return `saving what starts with ${clean(action.checkout.name)}`;
    case "forget":
      return `forgetting ${clean(action.checkout.name)}`;
    case "setDefault":
      return "changing where plain localhost goes";
    case "quit":
      return "quitting";
    default:
      return doingCleanUp(action);
  }
}

/** "both", "all 3" */
export const allOf = ({ length }: Checkout[]): string => (length === 2 ? "both" : `all ${length}`);

const countOf = ([first, ...others]: Checkout[]): string =>
  others.length === 0 && first ? clean(first.name) : `${others.length + 1} projects`;

/** "5 finished worktrees and 3 projects whose folders are gone" */
export function whatIsCleared({ checkouts, finished }: ClearAction): string {
  const gone = checkouts.length - finished.length;
  return joined([
    ...(finished.length > 0 ? [`${counted(finished.length, "finished worktree")}`] : []),
    ...(gone > 0
      ? [`${counted(gone, "project")} whose ${gone === 1 ? "folder is" : "folders are"} gone`]
      : []),
  ]);
}

function done(action: Action): string {
  switch (action.kind) {
    case "open":
      return `Opened ${clean(action.checkout.name)}.`;
    case "start":
      return `Started ${clean(action.checkout.name)} in the background. It keeps running when you quit.`;
    case "restart":
      return `Restarted ${clean(action.checkout.name)}.`;
    case "stopProject":
      return `Stopped ${clean(action.checkout.name)}.`;
    case "stopProgram":
      return `Stopped ${clean(action.row.name)}. It no longer holds ${portWords(action.row.ports)}.`;
    case "move":
      return (
        `Moved ${clean(action.checkout.name)} to Portmates. ` +
        "It runs in the background, and keeps running when you quit."
      );
    case "setKeepOn": {
      const name = clean(action.checkout.name);
      if (!action.keepOn) return `${name} stops by itself again when nobody uses it.`;
      return action.checkout.run
        ? `${name} stays on until you stop it.`
        : `${name} stays on from now on, once you start it.`;
    }
    case "stopAll":
      return `Stopped ${allOf(action.checkouts)} projects. r starts them again.`;
    case "resume":
      return (
        `Started ${countOf(action.checkouts)} in the background. ` +
        `${action.checkouts.length === 1 ? "It keeps" : "They keep"} running when you quit.`
      );
    case "clear": {
      const { length } = action.finished;
      const whose = length === 1 ? "Its folder and branch" : "Their folders and branches";
      const files = length > 0 ? ` ${whose} are still there.` : "";
      return `Forgot ${whatIsCleared(action)}.${files}`;
    }
    case "saveSetup": {
      const next = action.run ? " It is running, so this applies when it starts next." : "";
      const { worktrees = null } = action.choice;
      const isNew = worktrees !== (action.checkout.worktreeScript ?? null);
      const where = isNew ? ", and in its worktrees" : "";
      const { installs } = action.choice;
      const isOther =
        installs !== undefined && installs !== (action.checkout.installInWorktrees === true);
      const packages = isOther
        ? ` Its worktrees ${installs ? "install their packages when they start" : "no longer install their packages by themselves"}.`
        : "";
      const { cleansUp } = action.choice;
      const isOtherClean =
        cleansUp !== undefined && cleansUp !== (action.checkout.cleanUp === true);
      const cleaning = isOtherClean
        ? ` Its finished worktrees ${cleansUp ? "are cleaned up once a day from now on" : "stay until you delete them"}.`
        : "";
      return `Saved what starts with ${clean(action.checkout.name)}${where}.${packages}${cleaning}${next}`;
    }
    case "forget":
      if (action.gone) return `Forgot ${clean(action.checkout.name)}.`;
      return `Forgot ${clean(action.checkout.name)}. Its own files are still there.`;
    case "setDefault":
      return plainText(action);
    case "setAutostart": {
      const name = clean(action.checkout.name);
      if (action.autostart) return `${name} starts when you log in from now on, and then stays on.`;
      const last = action.isOnly ? " No project does now, so the login item is gone." : "";
      return `${name} no longer starts when you log in.${last}`;
    }
    case "setPort": {
      const { checkout, port, owner, isSet } = action;
      const name = clean(checkout.name);
      if (isSet) return `${name} was started again, on port ${port}.`;
      const set = `${clean(owner)} is set to port ${port}`;
      const isOwn = owner === checkout.name;
      if (checkout.run?.background)
        return `${set}, and ${isOwn ? "" : `${name} `}was started again.`;
      // How to start it again is in the details.
      return `${set}, which counts from ${isOwn ? "its next start" : `the next start of ${name}`}.`;
    }
    // Whoever did it says how that went.
    default:
      return "";
  }
}

/** "Plain localhost:3000 now goes to blog, and no longer to shop." */
function plainText({ name, ports, from = [] }: PlainChange): string {
  const isOne = ports.length === 1;
  const hosts = `Plain ${onLocalhost(ports)} now`;
  if (name === null) return `${hosts} ${isOne ? "shows" : "show"} the project list.`;
  const lost = from.length > 0 ? `, and no longer to ${joined(from.map(clean))}` : "";
  return `${hosts} ${isOne ? "goes" : "go"} to ${clean(name)}${lost}.`;
}
