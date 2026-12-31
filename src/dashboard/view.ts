import { KEPT_DAYS } from "../clean-up/kept.ts";
import { address, joined, localhosts } from "../commands/context.ts";
import { either } from "../elsewhere.ts";
import type { Finished } from "../finished.ts";
import { wasIdle } from "../registry.ts";
import { lastUsed } from "../status.ts";
import type {
  Checkout,
  LastRun,
  PortMapping,
  PortStatus,
  ProjectStatus,
  Status,
  Usage,
} from "../types.ts";
import { ART_COLUMNS, artLines } from "./art.ts";
import {
  answerKeys,
  cleaningLines,
  cleanUpQuestionLines,
  decisionLines,
  needing,
  noticeLines,
  scheduleOf,
} from "./clean-up-view.ts";
import { installingWords, installWords } from "./install.ts";
import type { Rgb } from "./keys.ts";
import { type Output, type Page, plain, visible } from "./output.ts";
import {
  type Choice,
  can,
  isWorktree,
  mainName,
  mainOf,
  type ScriptRow,
  type Setup,
} from "./setup.ts";
import {
  type AutostartAction,
  allOf,
  type ClearAction,
  choices,
  counted,
  type Family,
  type FamilyRow,
  finishedOf,
  type Group,
  groups,
  hiddenGone,
  isBeingStarted,
  isCleanUp,
  isRestarting,
  isRunning,
  isStopping,
  type Message,
  type MoveAction,
  moreStopped,
  type PortAction,
  type ProgramRow,
  type ProjectRow,
  plainName,
  portWords,
  type Question,
  type Row,
  runningProjects,
  type State,
  searchTerm,
  selectedRow,
  shortName,
  whatIsCleared,
} from "./state.ts";
import {
  ago,
  clean,
  duration,
  ends,
  lasting,
  left,
  memory,
  shellPath,
  shortPath,
  someOf,
  start,
  typed,
  width,
  wrap,
} from "./text.ts";

export interface Style {
  bold?: boolean;
  faint?: boolean;
  underline?: boolean;
  color?: "cyan" | "yellow" | "red";
}

export interface Span extends Style {
  text: string;
}

export interface Line {
  spans: Span[];
  /** The tint runs behind the whole line. */
  selected?: boolean;
}

export interface Screen {
  columns: number;
  rows: number;
  homeDir: string;
  now: number;
}

export const MIN_COLUMNS = 40;
export const MIN_ROWS = 10;
/** Below this, "Running for" goes, and the memory. */
const WIDE_COLUMNS = 80;
/** Below this, the CPU goes, when it was measured. */
const CPU_COLUMNS = 90;
/** A name leaves at least this much free for "at login" to stand behind it. */
const NOTE_ROOM = 10;
/** A name is cut to no less than this, to say how many worktrees it has. */
const NAME_ROOM = 8;
const DETAIL_LINES = 5;
/** Fewer lines of the list than this aren't worth keeping something else for. */
const LIST_LINES = 5;
/** The same for what puts a wrong port right, which stands nowhere else. */
const WRONG_LINES = 3;
const LABEL_WIDTH = 10;
/** How many projects a question names. */
const NAMED = 5;

export const isTooSmall = ({ columns, rows }: Pick<Screen, "columns" | "rows">): boolean =>
  columns < MIN_COLUMNS || rows < MIN_ROWS;

const span = (text: string, style: Style = {}): Span => ({ text, ...style });
const faint = (text: string): Span => span(text, { faint: true });
const bold = (text: string): Span => span(text, { bold: true });
const line = (...spans: Span[]): Line => ({ spans });
const BLANK = line();

const lineWidth = (spans: Span[]): number => spans.reduce((sum, { text }) => sum + width(text), 0);

/** Exactly `screen.rows` lines, none wider than `screen.columns`. */
export function draw(state: State, screen: Screen): Line[] {
  const lines = isTooSmall(screen)
    ? needsRoom()
    : state.output
      ? outputLines(state.output, state, screen)
      : state.setup
        ? setupLines(state.setup, state, screen)
        : state.cleaning
          ? cleaningLines(state, screen)
          : layOut(state, screen).lines;
  while (lines.length < screen.rows) lines.push(BLANK);
  return lines.slice(0, screen.rows).map((each) => clip(each, screen.columns));
}

/** Whether the opening art is on the screen. Once it isn't, it shouldn't come back. */
export const showsArt = (state: State, screen: Screen): boolean =>
  !isTooSmall(screen) &&
  !state.output &&
  !state.setup &&
  !state.cleaning &&
  layOut(state, screen).art;

const needsRoom = (): Line[] => [
  line(bold("Portmates needs more room")),
  line(span(`At least ${MIN_COLUMNS} columns and ${MIN_ROWS} rows.`)),
  line(bold("q"), faint(" quit")),
];

function clip({ spans, selected = false }: Line, columns: number): Line {
  let room = columns;
  const kept: Span[] = [];
  for (const each of spans) {
    const text = start(each.text, room);
    if (text !== "") kept.push({ ...each, text });
    if (text !== each.text) break;
    room -= width(text);
  }
  return { spans: kept, selected };
}

function layOut(state: State, screen: Screen): { lines: Line[]; art: boolean } {
  const { columns, rows } = screen;
  const rule = line(faint("─".repeat(columns)));
  const problem: Message | null =
    state.message ?? (state.problem ? { text: state.problem, error: true } : null);
  const message = problem ? messageLines(problem, screen) : null;
  const question = state.question ? questionLines(state.question, state, screen) : null;
  const row = selectedRow(state);
  // What ran before takes some lines of the list, and stopped projects have less to say.
  // It doesn't scroll with the list, because r starts all that it names.
  const { resume } = state.search === null ? choices(state) : { resume: null };
  const atLogin = state.status ? runningProjects(state.status).map(({ checkout }) => checkout) : [];
  let before = resume ? [...resumeLines(resume.checkouts, atLogin, columns - 2), BLANK] : [];
  const command = state.message?.command;
  const least = resume || command !== undefined ? DETAIL_LINES - 1 : DETAIL_LINES;
  /** The branch and what it uses are the first to go. */
  const describeRow = (extra: Extra) => {
    const found = question ?? (row ? detailLines(row, state, screen, extra) : null);
    if (found) while (found.length < least) found.push(BLANK);
    return found;
  };
  let details = describeRow({ branch: true, uses: true });

  const count = state.status ? runningProjects(state.status).length : 0;
  const running = state.status ? `${count} running` : "";
  const title = [titleLine("Portmates", [faint(running)], screen)];
  const tops =
    state.search === null
      ? [
          ...portLines(state, screen),
          ...loginItemLines(state, screen),
          ...noticeLines(state, screen),
        ]
      : [searchLine(state, screen)];
  const body = bodyLines(state, screen);

  // What there is no room for goes in this order, until the list has a few lines.
  const parts = { details: details !== null, air: true, tops: tops.length, rule: true, art: false };
  const above = () => {
    const shown = tops.slice(0, parts.tops);
    const between = parts.air ? [BLANK] : [];
    const top = parts.art ? artLines(count, running, columns) : title;
    return [...top, ...between, ...shown, ...(shown.length > 0 ? between : [])];
  };
  const below = () => [
    ...(parts.details && details ? [rule, ...details] : []),
    ...(parts.rule && (!message || command !== undefined) ? [rule] : []),
    ...(message ?? []),
    ...keyLines(state, screen, parts.details),
  ];
  const room = () => rows - above().length - before.length - below().length;
  // The art is only for looks, so nothing makes way for it but what a project uses: that is only
  // measured some seconds after the start, and the art would go again right then.
  parts.art = state.opening && state.search === null && columns >= ART_COLUMNS;
  if (parts.art && room() < body.lines.length) {
    const all = details;
    details = describeRow({ branch: true, uses: false });
    if (room() < body.lines.length) {
      parts.art = false;
      details = all;
    }
  }
  const enough = Math.min(LIST_LINES, body.lines.length);
  if (room() < enough && !question) details = describeRow({ branch: false, uses: false });
  // What puts a wrong port right stands nowhere else, so there the details go last. Nor does
  // why nothing starts in a worktree.
  const isWrong =
    row?.kind === "project" &&
    (row.project.wrongPort !== undefined ||
      (!isRunning(row.project) && row.project.worktreeChoice?.isMissing === true));
  if (room() < enough && !question && !isWrong) parts.details = false;
  if (room() < enough) parts.air = false;
  if (room() < enough) before = [];
  if (room() < enough) parts.tops = Math.min(1, tops.length);
  if (room() < enough && state.search === null) parts.tops = 0;
  // The project itself has to stay in sight, and where the list goes on.
  if (room() < (isWrong ? Math.min(WRONG_LINES, enough) : enough) && !question) {
    parts.details = false;
  }
  if (room() < enough) parts.rule = false;

  // A question matters more than the list, and its first lines and keys most of all.
  if (question && room() < 0) question.length = Math.max(1, question.length + room());

  const list = listLines(body, Math.max(0, room()));
  while (list.length < room()) list.push(BLANK);
  return { lines: [...above(), ...before, ...list, ...below()], art: parts.art };
}

export function titleLine(title: string, right: Span[], { columns }: Screen): Line {
  const room = columns - lineWidth(right) - 1;
  const left = cut(title, room);
  return line(bold(left), span(" ".repeat(room + 1 - width(left))), ...right);
}

// The output

/** The rows of the screen that output has: all but the title, the keys and what is around them. */
export const outputPage = ({ columns, rows }: Pick<Screen, "columns" | "rows">): Page => ({
  columns,
  rows: rows - 4,
});

function outputLines(output: Output, state: State, screen: Screen): Line[] {
  const { columns } = screen;
  const project = state.status?.projects.find(
    ({ checkout }) => checkout.name === output.checkout.name,
  );
  const page = outputPage(screen);
  const { run, lastRun } = (project ?? output).checkout;
  const prefixes = (run?.extras ?? lastRun?.extras ?? []).map(({ name }) => `${clean(name)} │`);
  const shown = visible(output, page).map((text) => {
    const prefix = prefixes.find((each) => text.startsWith(each));
    if (prefix === undefined) return line(span(text));
    return line(span(prefix, { color: "cyan" }), span(text.slice(prefix.length)));
  });
  if (shown.length === 0) {
    shown.push(line(faint(output.text === null ? "Reading…" : "Nothing was printed yet.")));
  }
  while (shown.length < page.rows) shown.push(BLANK);

  const problem = state.message ?? (output.problem ? { text: output.problem, error: true } : null);
  return [
    titleLine(
      `${clean(output.checkout.name)} output`,
      project ? stateSpans(project, state, screen) : [],
      screen,
    ),
    BLANK,
    ...shown,
    // One line, so that the output doesn't jump.
    problem ? firstLine(problem, screen) : line(faint("─".repeat(columns))),
    ...flow([key("↑↓", "scroll"), key("esc", "back"), key("q", "quit")], columns),
  ];
}

/** "Ready, 38m" */
function stateSpans(project: ProjectStatus, state: State, screen: Screen): Span[] {
  const row = { kind: "project", id: `project ${project.checkout.name}`, project } as const;
  const { word, color, startedAt } = describe(row, state);
  const time = startedAt === null ? "" : `, ${duration(screen.now - startedAt)}`;
  return [color ? span(word + time, { color }) : faint(word + time)];
}

// The setup

/** Fewer than this many lines about the selected script would move the list when it changes. */
const ABOUT_LINES = 3;

function setupLines(setup: Setup, state: State, screen: Screen): Line[] {
  const { columns, rows } = screen;
  const { checkout, choice, selected } = setup;
  const name = clean(checkout.name);
  const title = titleLine(`${name} setup`, [faint("from its package.json")], screen);
  const hasWorktrees = choice?.worktrees !== undefined;
  const intro = wrap(
    `Choose what starts when you start ${name}${hasWorktrees ? ", and what starts in its worktrees" : ""}.`,
    columns - 2,
  );
  const rule = line(faint("─".repeat(columns)));
  const message = state.message ? messageLines(state.message, screen) : [rule];
  const { makeMain, toggle, mark } = can(setup);
  const { installs, cleansUp } = choice ?? {};
  let marks = "start in worktrees";
  if (choice?.worktrees === selected) {
    marks = choice.main === selected ? "let worktrees follow the main one" : "not in worktrees";
  }
  const keys = [
    ...(choice ? [key("↑↓", "choose")] : []),
    ...(makeMain ? [key("m", "make it the main one")] : []),
    ...(toggle ? [key("space", "start alongside")] : []),
    ...(mark ? [key("w", marks)] : []),
    ...(installs
      ? [key("i", installs.isOn ? "don’t install in worktrees" : "install in worktrees")]
      : []),
    ...(cleansUp === undefined
      ? []
      : [key("c", cleansUp ? "don’t clean up" : "clean up finished ones")]),
    ...(choice ? [key("enter", "save")] : []),
    key("esc", "cancel"),
  ];
  const at = scriptColumns(screen, hasWorktrees);
  const words = `${"  Script".padEnd(at.starts)}${"Starts".padEnd((at.runs ?? columns) - at.starts)}`;
  const heading = line(faint(at.runs === null ? words.trimEnd() : `${words}Runs`));
  const body: Body = { lines: [{ line: heading, heading }], selected: String(selected) };
  for (const [i, row] of (choice?.rows ?? []).entries()) {
    body.lines.push({ line: scriptLine(row, i, setup, screen), id: String(i) });
  }
  if (!choice) body.lines = [{ line: line(faint("  Reading its scripts…")) }];

  const about = choice ? aboutScript(setup, state, screen) : [];
  // The longest of them, or else the list would move from one script to another.
  const longest = hasWorktrees ? 1 + wrap(followed(name).join(" "), columns - 2).length : 0;
  while (about.length < Math.max(ABOUT_LINES, longest)) about.push(BLANK);
  const below = [...message, ...flow(keys, columns)];
  // What there is no room for goes in this order, until the list has a few lines.
  const aboutWorktrees = [
    ...(installs ? [installLine(installs, screen)] : []),
    ...(cleansUp === undefined ? [] : [cleanUpLine(cleansUp, screen)]),
  ];
  let packages = aboutWorktrees.length > 0 ? [BLANK, ...aboutWorktrees] : [];
  let middle = [rule, ...about];
  let above = [title, BLANK, ...intro.map((text) => line(span(`  ${text}`))), BLANK];
  const room = () => rows - above.length - packages.length - middle.length - below.length;
  const enough = Math.min(LIST_LINES, body.lines.length);
  if (room() < enough) above = [title];
  if (room() < enough) packages = packages.slice(1);
  if (room() < enough) middle = [];
  if (room() < 1) packages = [];
  const list = listLines(body, Math.max(0, room()));
  const free = room() - list.length;
  // Right below the scripts, wherever those end.
  list.push(...packages);
  for (let i = 0; i < free; i++) list.push(BLANK);
  return [...above, ...list, ...middle, ...below];
}

/** Whether the worktrees install their packages when they start. */
const installLine = ({ isOn, command }: NonNullable<Choice["installs"]>, screen: Screen): Line =>
  switchLine(
    "Packages of worktrees",
    isOn,
    isOn ? "✓ Install at start" : "Not installed",
    command ? clean(typed(command)) : "nothing without a lockfile",
    screen,
  );

/** Whether finished worktrees are cleaned up. */
const cleanUpLine = (isOn: boolean, screen: Screen): Line =>
  switchLine(
    "Finished worktrees",
    isOn,
    isOn ? "✓ Clean up" : "Not cleaned up",
    isOn ? `once a day, kept for ${KEPT_DAYS} days` : "they stay until you delete them",
    screen,
  );

function switchLine(what: string, isOn: boolean, words: string, runs: string, screen: Screen) {
  const at = scriptColumns(screen, true);
  const spans = [span(`  ${cut(what, at.starts - 3)}`.padEnd(at.starts))];
  spans.push(isOn ? span(words, { color: "cyan" }) : faint(words));
  if (at.runs !== null) {
    spans.push(span(" ".repeat(at.runs - lineWidth(spans))));
    spans.push(faint(cutEnd(runs, screen.columns - at.runs)));
  }
  return line(...spans);
}

/** Where the columns begin. Narrow ones have no room for what the scripts run. */
const scriptColumns = (
  { columns }: Screen,
  hasWorktrees: boolean,
): { starts: number; runs: number | null } =>
  columns < WIDE_COLUMNS
    ? { starts: columns - (hasWorktrees ? 18 : 14), runs: null }
    : { starts: 30, runs: 52 };

/** How a script starts as it is chosen now. "" when it doesn't. */
function startsAs({ main, extras, worktrees }: Choice, index: number): string {
  const inWorktrees = worktrees === index;
  if (main === index) {
    return inWorktrees || worktrees === null ? "● Main, worktrees" : "● Main";
  }
  if (extras.includes(index)) return `+ Alongside${inWorktrees ? " ◆" : ""}`;
  return inWorktrees ? "◆ In worktrees" : "";
}

function scriptLine(row: ScriptRow, index: number, setup: Setup, screen: Screen): Line {
  const { choice } = setup;
  const at = scriptColumns(screen, choice?.worktrees !== undefined);
  const selected = index === setup.selected;
  const spans = [
    selected ? bold("› ") : span("  "),
    span(cut(clean(row.name), at.starts - 3), { bold: selected }),
  ];
  const until = (column: number) =>
    spans.push(span(" ".repeat(Math.max(0, column - lineWidth(spans)))));
  until(at.starts);
  const starts = choice ? startsAs(choice, index) : "";
  if (starts !== "") spans.push(span(starts, { color: "cyan" }));
  if (at.runs !== null) {
    until(at.runs);
    const runs = row.isMissing ? "not in this package.json" : clean(row.runs);
    spans.push(faint(cutEnd(runs, screen.columns - at.runs)));
  }
  return { spans, selected };
}

/** What the selected script does as it is chosen now. */
function aboutScript({ checkout, choice, selected }: Setup, state: State, screen: Screen): Line[] {
  const row = choice?.rows[selected];
  if (!row) return [];
  const text = (words: string, style: Style = {}) =>
    wrap(words, screen.columns - 2).map((each) => line(span(`  ${each}`, style)));
  const name = clean(checkout.name);
  const script = clean(row.name);
  const isMain = choice.main === selected;
  if (isWorktree(checkout) && row.script && !isMain) {
    const main = clean(mainName(checkout, state.status));
    const extras = mainOf(checkout, state.status)?.setup?.extras ?? [];
    const why = extras.some((extra) => extra.name === row.name)
      ? `That is why it isn’t taken over from ${main}. `
      : "";
    return [
      line(
        span("  ▲", { color: "yellow" }),
        span(` ${cut(`This is a worktree of ${main}`, screen.columns - 4)}`, {
          bold: true,
          color: "yellow",
        }),
      ),
      ...text(
        `If ${script} changes something shared, such as a dev backend, your other worktrees get it too.`,
      ),
      ...text(`${why}Choose it only if this one should be in charge.`, { faint: true }),
    ];
  }
  const { worktrees } = choice;
  const title = line(bold(`  ${cut(script, screen.columns - 2)}`));
  if (row.isMissing) {
    if (worktrees !== selected) return [title, ...text("No longer chosen for the worktrees.")];
    return [
      title,
      ...text(`Starts in each worktree of ${name} that has it. This checkout has no such script.`),
      ...text("A worktree without it isn’t started.", { faint: true }),
    ];
  }
  const isMarked = worktrees === selected;
  let does = `Doesn’t start with ${name}${worktrees === undefined ? "" : ", nor in its worktrees"}.`;
  if (isMain && worktrees === null) {
    return [title, ...twoTone(...followed(name), screen.columns - 2)];
  }
  if (isMain) {
    does = isMarked
      ? `Starts when you start ${name}, and in its worktrees, as chosen for those. When it ends, what runs alongside is stopped.`
      : `Starts when you start ${name}. When it ends, what runs alongside is stopped too.`;
  } else if (choice.extras.includes(selected)) {
    does =
      `Starts and stops with ${name}, in the background. ` +
      (isMarked
        ? "In its worktrees it starts on its own, as the main one."
        : "Its output is shown together with the main one.");
  } else if (isMarked) {
    const main = choice.main === null ? undefined : choice.rows[choice.main];
    const instead = main?.script ? ` instead of ${clean(main.name)}` : "";
    const without = choice.extras.length > 0 ? ", without what runs alongside" : "";
    return [
      title,
      ...text(`Starts in each worktree of ${name}${instead}${without}.`),
      ...text("A worktree with a choice of its own keeps that.", { faint: true }),
    ];
  }
  return [title, ...text(does)];
}

/** What the main script does while nothing is chosen for the worktrees, and a hint. */
const followed = (name: string): [string, string] => [
  `Starts when you start ${name}, and in its worktrees too. When it ends, what runs alongside ` +
    "is stopped.",
  "If it changes a shared backend, choose another for worktrees with w.",
];

/** One paragraph whose second part is faint. */
function twoTone(first: string, second: string, room: number): Line[] {
  let left = first.length + 1;
  return wrap(`${first} ${second}`, room).map((each) => {
    const plainPart = each.slice(0, Math.max(0, left));
    left -= each.length + 1;
    return line(span(`  ${plainPart}`), faint(each.slice(plainPart.length)));
  });
}

const cutEnd = (text: string, room: number): string =>
  width(text) <= room ? text : `${start(text, room - 1)}…`;

// The top

function portLines(state: State, screen: Screen): Line[] {
  const { status } = state;
  if (!status) return [];
  const used = new Set(
    runningProjects(status).flatMap(({ checkout }) =>
      checkout.ports.map((each) => each.publicPort),
    ),
  );
  const shown = status.ports.filter(
    ({ port, holder }) => used.has(port) || (holder.kind !== "proxy" && holder.kind !== "nobody"),
  );
  const limit = Math.max(1, Math.floor(screen.rows / 6));
  if (shown.length <= limit) return shown.map((each) => portLine(each, status, screen));
  // The ones with something wrong go first.
  const sorted = [
    ...shown.filter(({ holder }) => holder.kind !== "proxy"),
    ...shown.filter(({ holder }) => holder.kind === "proxy"),
  ];
  const rest = sorted.slice(limit - 1);
  const said = rest.map(({ port, holder }) => {
    if (holder.kind !== "proxy") return `${port} is held`;
    const name = plainRunning(status, port);
    return name === null ? `${port} shows the list` : `${port} goes to ${clean(name)}`;
  });
  const ports = rest.map(({ port }) => String(port));
  const room = screen.columns - 12;
  const all = said.join(", ");
  const words = width(all) <= room ? all : someOf(ports, room);
  return [
    ...sorted.slice(0, limit - 1).map((each) => portLine(each, status, screen)),
    line(faint(`  ${rest.length} more: ${words}`)),
  ];
}

/** The project that plain localhost leads to on this port. One that doesn't run gets nothing. */
function plainRunning(status: Status, port: number): string | null {
  const name = plainName(status, port);
  return runningProjects(status).some(({ checkout }) => checkout.name === name) ? name : null;
}

/** That nothing starts at login, although it was chosen. Portmates can't change that itself. */
function loginItemLines({ status }: State, { columns }: Screen): Line[] {
  if (!status?.loginItemOff) return [];
  const names = status.projects
    .filter(({ checkout }) => checkout.autostart)
    .map(({ checkout }) => clean(checkout.name));
  if (names.length === 0) return [];
  const label = "Start at login";
  const room = columns - label.length - 4;
  const short = "is turned off in macOS";
  const tail = ` won’t start by ${names.length === 1 ? "itself" : "themselves"}`;
  const some = someOf(names, room - width(`${short}, so ${tail}`));
  const long = `${short}, so ${some}${tail}`;
  const yellow = { color: "yellow" } as const;
  const words = width(long) <= room ? long : short;
  return [line(span("▲ ", yellow), bold(label), span(`  ${words}`, yellow))];
}

function portLine({ port, holder }: PortStatus, status: Status, { columns }: Screen): Line {
  const host = `localhost:${port}`;
  const room = columns - host.length - 4;
  if (holder.kind === "proxy") {
    const name = plainRunning(status, port);
    const words =
      name === null
        ? [faint("shows the "), span("project list")]
        : [faint("goes to "), span(cut(clean(name), room - 8))];
    return line(span("  "), bold(host), span("  "), ...words);
  }
  const named = (before: string, name: string, after: string) =>
    `${before}${cut(clean(name), room - width(before) - width(after))}${after}`;
  let words = "doesn’t answer. Project windows still work";
  if (holder.kind === "unknown") words = "is held by another user’s program";
  if (holder.kind === "project") words = named("is used by ", holder.name, " itself");
  if (holder.kind === "program") {
    const long = named("is held by ", holder.name, ", which Portmates didn’t start");
    const name = clean(holder.name);
    // A narrow screen has the group's title to say the rest.
    words = long.includes(name) ? long : named("is held by ", holder.name, "");
  }
  const yellow = { color: "yellow" } as const;
  const fitting = width(words) <= room ? words : `${start(words, room - 1)}…`;
  return line(span("▲ ", yellow), bold(host), span(`  ${fitting}`, yellow));
}

function searchLine(state: State, { columns }: Screen): Line {
  const search = state.search ?? "";
  const count = groups(state).flatMap((group) => group.rows).length;
  const matches = `  ${count} ${count === 1 ? "match" : "matches"}`;
  const room = columns - matches.length - 3;
  // The end of a long search is where the typing happens.
  let shown = search;
  while (width(shown) > room) shown = [...shown].slice(1).join("");
  return line(span("/ ", { bold: true, color: "cyan" }), bold(shown), span("█"), faint(matches));
}

// The list

export interface Body {
  /** `heading` is what to show at the top for the lines below it, `rows` how many a line stands for. */
  lines: { line: Line; id?: string; heading?: Line; rows?: number }[];
  selected: string | null;
}

function bodyLines(state: State, screen: Screen): Body {
  const { status, search } = state;
  const lines: Body["lines"] = [];
  const add = (...added: Line[]) => {
    for (const each of added) lines.push({ line: each });
  };
  const body: Body = { lines, selected: state.selected };
  if (!status) {
    add(line(faint("  Reading what runs…")));
    return body;
  }

  const room = screen.columns - 2;
  const at = columnsFor(state, screen);
  const shown = groups(state);
  const idle = status.projects.length > 0 && runningProjects(status).length === 0;
  if (idle && shown.length > 0 && search === null && !choices(state).resume) {
    const hint = status.projects.some(({ start }) => start)
      ? "Nothing is running. Choose a project below and press enter to start it."
      : "Nothing is running. Choose a project below to see how to start it.";
    add(...wrap(hint, room).map((text) => line(faint(`  ${text}`))), BLANK);
  }
  for (const [i, group] of shown.entries()) {
    if (i > 0) add(BLANK);
    const heading = headerLine(group.title, at);
    lines.push({ line: i === 0 ? heading : headerLine(group.title, null), heading });
    for (const row of group.rows) lines.push({ line: rowLine(row, state, at, screen), id: row.id });
  }
  if (search !== null) {
    if (shown.length === 0) add(line(faint("  No project has that in its name.")));
    return body;
  }
  if (status.projects.length === 0) add(...emptyLines(shown, room));
  const more = moreStopped(state, status);
  if (more > 0) lines.push({ line: line(faint(`    ${more} more stopped`)), rows: more });
  const gone = hiddenGone(state, status);
  if (gone.length > 0) {
    if (!shown.some(({ title }) => title === "Stopped")) {
      if (shown.length > 0) add(BLANK);
      add(headerLine("Stopped", null));
    }
    lines.push({ line: goneLine(gone, room - 2), rows: gone.length });
  }
  return body;
}

/** The projects whose folder is gone, on one line: nothing can be done but to forget them. */
function goneLine(gone: Checkout[], room: number): Line {
  const what = `${gone.length} whose folder is gone`;
  const names = someOf(
    gone.map(({ name }) => clean(name)),
    room - width(what) - 2,
  );
  const all = `${what}: ${names}`;
  return line(span("  ✕ ", { color: "yellow" }), faint(width(all) <= room ? all : what));
}

/** What ran before, for when somebody comes back. `atLogin` are the ones that began by themselves. */
function resumeLines(checkouts: Checkout[], atLogin: Checkout[], room: number): Line[] {
  const names = checkouts.map(({ name }) => clean(name));
  const one = names.length === 1;
  const which = one ? "This" : `These ${names.length}`;
  const up = atLogin.map(({ name }) => clean(name));
  const ran =
    up.length === 0
      ? `Nothing is running. ${which} ran before:`
      : `${someOf(up, Math.floor(room / 3))} started at login. ${which} ran before too:`;
  return [
    ...wrap(ran, room).map((text) => line(span(`  ${text}`))),
    line(bold(`  ${someOf(names, room)}`)),
    BLANK,
    line(
      span("  r", { bold: true, color: "cyan" }),
      span(one ? " starts it again." : " starts them again."),
    ),
  ];
}

function emptyLines(shown: Group[], room: number): Line[] {
  const text = (words: string, style: Style) =>
    wrap(words, room).map((each) => line(span(`  ${each}`, style)));
  return [
    // Without a line about a port, the text starts a little lower.
    ...(shown.length > 0 ? [BLANK] : [BLANK, BLANK, BLANK, BLANK]),
    ...text("No projects yet.", { bold: true }),
    BLANK,
    ...text("Go to a project’s folder and start it through Portmates:", { faint: true }),
    BLANK,
    ...text("portmates run -- bun run dev", { color: "cyan" }),
    BLANK,
    ...text("Use your own dev command after the two dashes. The project appears here by itself.", {
      faint: true,
    }),
  ];
}

/** Where the columns begin. Null for one that isn't there. */
interface Columns {
  port: number;
  status: number;
  memory: number | null;
  cpu: number | null;
  time: number | null;
}

/** Names get what the others leave. What a project uses has columns once that was measured. */
function columnsFor({ measured }: State, { columns }: Screen): Columns {
  const none = { memory: null, cpu: null, time: null };
  if (columns < WIDE_COLUMNS) return { ...none, port: columns - 24, status: columns - 16 };
  if (measured) {
    const isWide = columns >= CPU_COLUMNS;
    const time = columns - (isWide ? 14 : 12);
    const cpu = isWide ? time - 7 : null;
    const memory = (cpu ?? time) - 9;
    const state = memory - (isWide ? 18 : 17);
    return { port: state - 10, status: state, memory, cpu, time };
  }
  const extra = columns - WIDE_COLUMNS;
  const time = columns - Math.min(18, 12 + Math.floor(extra * 0.3));
  const state = time - Math.min(20, 16 + Math.floor(extra * 0.2));
  return { ...none, port: state - 10, status: state, time };
}

/** The title of a group, with the names of the columns when it is the first. */
function headerLine(title: string, at: Columns | null): Line {
  let words = `  ${title}`;
  if (at) {
    words = `${words.padEnd(at.port)}Port`.padEnd(at.status);
    words += "Status";
    if (at.memory !== null) words = `${words.padEnd(at.memory)}Memory`;
    if (at.cpu !== null) words = `${words.padEnd(at.cpu)} CPU`;
    if (at.time !== null) words = `${words.padEnd(at.time)}Running for`;
  }
  return line(faint(words));
}

function rowLine(row: Row, state: State, at: Columns, screen: Screen): Line {
  const selected = row.id === state.selected;
  const { symbol, word, color, startedAt } = describe(row, state);
  const stopped = word.startsWith("Stopped") || word === "Finished";
  const main: Style = stopped && !selected ? { faint: true } : {};
  const colored: Style = color ? { color } : { faint: true };

  const spans: Span[] = [
    selected ? bold("› ") : span("  "),
    span(`${symbol} `, selected && color ? { ...colored, bold: true } : colored),
  ];
  const free = () => at.port - 2 - lineWidth(spans);
  const style = { ...main, bold: selected };
  if (row.kind === "family") spans.push(...familySpans(row.family, state, free(), style));
  else {
    const name = row.kind === "program" ? row.name : row.project.checkout.name;
    const term = state.search === null ? "" : searchTerm(state.search);
    const below = row.kind === "project" ? row.below : undefined;
    if (below !== undefined) spans.push(span("  "));
    const notes = row.kind === "project" ? foldedNotes(row, state) : [];
    const least = noteWidth(notes.at(-1));
    const room = free() - least < NAME_ROOM ? free() : free() - least;
    spans.push(...nameSpans(clean(below ?? name), term, room, style));
    const starts = row.kind === "project" && row.project.checkout.autostart;
    if (starts && free() >= NOTE_ROOM + least) spans.push(faint("  at login"));
    const note = notes.find((each) => noteWidth(each) <= free());
    if (note) spans.push(...note);
  }
  const until = (column: number) =>
    spans.push(span(" ".repeat(Math.max(0, column - lineWidth(spans)))));
  until(at.port);
  spans.push(span(portColumn(row, at.status - at.port - 1), main));
  until(at.status);
  spans.push(span(word, colored));
  const quiet: Style = selected ? {} : { faint: true };
  const uses =
    row.kind === "project" &&
    isRunning(row.project) &&
    row.project.state !== "installing" &&
    !isRestarting(state, row.project);
  const usage = uses ? row.project.usage : undefined;
  // On the right, so that a bigger number is a longer one.
  if (at.memory !== null && uses) {
    until(at.memory);
    spans.push(span((usage ? memory(usage.memory) : UNKNOWN).padStart(6), quiet));
  }
  if (at.cpu !== null && uses) {
    until(at.cpu);
    spans.push(span((usage ? share(usage) : UNKNOWN).padStart(4), quiet));
  }
  if (at.time !== null && startedAt !== null) {
    until(at.time);
    spans.push(span(duration(screen.now - startedAt), quiet));
  }
  return { spans, selected };
}

const noteWidth = (note: Span[] = []): number => lineWidth(note);

/**
 * How many worktrees are folded into a project's line, and how many of all need a person: all
 * that can be said, or less.
 */
function foldedNotes({ project, family, below }: ProjectRow, state: State): Span[][] {
  const { dir, mainDir } = project.checkout;
  if (below !== undefined || mainDir !== undefined) return [];
  const needs = needsNote(needing(state, dir));
  const isFolded = family !== undefined && !family.isOpen;
  if (!isFolded) return needs ? [[faint("  "), needs]] : [];
  const all = `  ${counted(family.worktrees.length, "worktree")}`;
  const { length } = finishedIn(family, state);
  const finished = length > 0 ? `${all}, ${length} finished` : all;
  const notes = [[faint(finished)], [faint(all)]];
  if (!needs) return length > 0 ? notes : notes.slice(1);
  return [
    [faint(`${finished}, `), needs],
    [faint(`${all}, `), needs],
    [faint("  "), needs],
    [faint(all)],
  ];
}

const needsNote = (count: number): Span | null =>
  count === 0 ? null : span(`${count} ${count === 1 ? "needs" : "need"} you`, { color: "yellow" });

/** "8 worktrees of shop  3 finished" */
function familySpans(family: Family, state: State, room: number, style: Style): Span[] {
  const all = counted(family.worktrees.length, "worktree");
  const left = room - width(all) - 4;
  // The number says more than a piece of the name.
  const name = left < NAME_ROOM ? "" : ` of ${cut(clean(family.name), left)}`;
  const { length } = finishedIn(family, state);
  const finished = length > 0 ? [faint(`  ${length} finished`)] : [];
  const needs = needsNote(needing(state, family.dir));
  const asks = needs ? [faint(length > 0 ? ", " : "  "), needs] : [];
  const text = all + name;
  const fits = (note: Span[]) => width(text) + lineWidth(note) <= room;
  const note = [[...finished, ...asks], finished].find(fits) ?? [];
  return [span(text, style), ...note];
}

const finishedIn = ({ worktrees }: Family, state: State) =>
  worktrees.flatMap((project) => finishedOf(state, project) ?? []);

/** What a project uses, while that isn't measured. */
const UNKNOWN = "…";

/** Of one core, as Activity Monitor counts. It takes two looks, so at first there is none. */
const share = ({ cpu }: Usage): string => (cpu === null ? UNKNOWN : `${Math.round(cpu)}%`);

function describe(row: Row, state: State) {
  const yellow = "yellow" as const;
  if (row.kind === "family") return { symbol: "○", word: "Stopped", color: null, startedAt: null };
  const startedAt =
    row.kind === "program" ? row.program.startedAt : (row.project.checkout.run?.startedAt ?? null);
  if (isStopping(state, row)) {
    return { symbol: "◌", word: "Stopping", color: yellow, startedAt };
  }
  if (row.kind === "program") {
    return { symbol: "▲", word: "Holds the port", color: yellow, startedAt };
  }
  if (isRestarting(state, row.project)) {
    const { restartingSince = null } = row.project;
    return { symbol: "◌", word: "Restarting", color: yellow, startedAt: restartingSince };
  }
  if (!isRunning(row.project) && isBeingStarted(state, row.project)) {
    return { symbol: "◌", word: "Starting", color: yellow, startedAt: null };
  }
  if (!isRunning(row.project) && row.project.gone) {
    return { symbol: "✕", word: "Folder gone", color: yellow, startedAt: null };
  }
  if (finishedOf(state, row.project)) {
    return { symbol: "✓", word: "Finished", color: null, startedAt: null };
  }
  const { wrongPort } = row.project;
  if (wrongPort) {
    const { found } = wrongPort;
    const where = found.length === 1 ? `On port ${found[0]}` : "On other ports";
    return { symbol: "▲", word: where, color: yellow, startedAt };
  }
  const broken = row.project.checkout.run?.extras?.filter((each) => each.state === "failed").length;
  switch (row.project.state) {
    case "ready":
      if (broken) return { symbol: "▲", word: `Ready, ${broken} failed`, color: yellow, startedAt };
      return { symbol: "●", word: "Ready", color: "cyan" as const, startedAt };
    case "installing":
      return { symbol: "◌", word: "Installing", color: yellow, startedAt };
    case "starting":
      return { symbol: "◌", word: "Starting", color: yellow, startedAt };
    case "silent":
      return { symbol: "▲", word: "No answer", color: yellow, startedAt };
    case "stopped":
      return {
        symbol: "○",
        word: wasIdle(row.project.checkout) ? "Stopped, unused" : "Stopped",
        color: null,
        startedAt: null,
      };
    case "failed":
      return { symbol: "✕", word: "Failed", color: "red" as const, startedAt: null };
  }
}

/** The name, with what the search found underlined, also when its middle is cut out. */
function nameSpans(name: string, term: string, room: number, style: Style): Span[] {
  const cutAt = ends(name, room);
  const from = term === "" ? -1 : name.toLowerCase().indexOf(term);
  const part = (text: string, offset: number): Span[] => {
    const first = Math.max(0, Math.min(text.length, from - offset));
    const last = Math.max(0, Math.min(text.length, from + term.length - offset));
    if (from < 0 || first === last) return [span(text, style)];
    return [
      span(text.slice(0, first), style),
      { text: text.slice(first, last), bold: style.bold === true, underline: true, color: "cyan" },
      span(text.slice(last), style),
    ];
  };
  if (!cutAt) return part(name, 0);
  const [head, tail] = cutAt;
  return [...part(head, 0), span("…", style), ...part(tail, name.length - tail.length)];
}

/** "3000 3001", or "3000 +2" when they don't all fit. "13001+2" in a narrow window. */
function portColumn(row: Row, room: number): string {
  const ports = portsIn(row);
  const all = ports.join(" ");
  if (all.length <= room) return all;
  const short = `${ports[0]} +${ports.length - 1}`;
  return short.length <= room ? short : start(short.replace(" ", ""), room);
}

function portsIn(row: Row): number[] {
  if (row.kind === "program") return row.ports;
  const projects = row.kind === "family" ? row.family.worktrees : [row.project];
  const ports = projects.flatMap(({ checkout }) => checkout.ports.map((each) => each.publicPort));
  return [...new Set(ports)];
}

/**
 * The part of the list that fits, with the selected row in it. It says how many
 * rows are above and below, and keeps the title of the group at the top.
 */
export function listLines({ lines, selected }: Body, room: number): Line[] {
  if (lines.length <= room) return lines.map((each) => each.line);
  const at = Math.max(
    0,
    lines.findIndex(({ id }) => id !== undefined && id === selected),
  );
  const first = Math.max(0, Math.min(at - Math.floor(room / 2), lines.length - room));
  const shown = lines.slice(first, first + room).map((each) => each.line);
  if (room < LIST_LINES) return shown;

  const count = (part: Body["lines"]) =>
    part.reduce((sum, { id, rows = 0 }) => sum + (id === undefined ? rows : 1), 0);
  // The lines that say it take the place of a row or two themselves.
  const above = count(lines.slice(0, first + 2));
  if (first > 0 && above > 0) {
    shown[0] = lines.slice(0, first + 2).findLast((each) => each.heading)?.heading ?? BLANK;
    shown[1] = line(faint(`  ↑ ${above} more above`));
  }
  const below = count(lines.slice(first + room - 1));
  if (first + room < lines.length && below > 0)
    shown[room - 1] = line(faint(`  ↓ ${below} more below`));
  return shown;
}

// The details, the questions and the keys

export const tilde = (dir: string, homeDir: string): string => {
  if (dir === homeDir) return "~";
  return clean(dir.startsWith(`${homeDir}/`) ? `~${dir.slice(homeDir.length)}` : dir);
};

export function cut(text: string, room: number): string {
  const parts = ends(text, Math.max(1, room));
  return parts ? `${parts[0]}…${parts[1]}` : text;
}

type Detail = (label: string, value: string, note?: string, style?: Style) => Line;

/** The lines of the details that aren't always there. */
interface Extra {
  branch: boolean;
  uses: boolean;
}

function detailLines(row: Row, state: State, screen: Screen, extra: Extra): Line[] {
  const room = screen.columns - 2 - LABEL_WIDTH;
  const detail: Detail = (label, value, note = "", style = {}) =>
    line(
      faint(`  ${label.padEnd(LABEL_WIDTH)}`),
      span(cut(clean(value), room - width(note)), style),
      faint(note),
    );
  const folder = (dir: string | null) =>
    detail("Folder", dir === null ? "unknown" : shortPath(tilde(dir, screen.homeDir), room));

  if (row.kind === "program") {
    const { program, ports } = row;
    const blocked = (state.status ? runningProjects(state.status) : []).flatMap(({ checkout }) =>
      checkout.ports
        .filter((each) => ports.includes(each.publicPort))
        .map((each) => address(checkout, each.publicPort).replace("http://", "")),
    );
    return [
      line(bold(`  ${cut(clean(row.name), screen.columns - 2)}`)),
      detail("Program", `${clean(program.command)}, process ${program.pid}`),
      folder(program.dir),
      detail("Blocks", blocked.length > 0 ? someOf(blocked, room) : "Nothing that runs now"),
      detail("Still OK", "Project windows"),
    ];
  }

  if (row.kind === "family") return familyLines(row, state, screen, detail);

  const { checkout, gone } = row.project;
  const title = line(bold(`  ${cut(clean(checkout.name), screen.columns - 2)}`));
  const shown = extra.branch ? row.project.branch : undefined;
  const places = [folder(checkout.dir), ...(shown === undefined ? [] : [detail("Branch", shown)])];
  if (!isRunning(row.project) && gone) {
    const why =
      "This folder is gone, so the project can’t be started. Its sign-ins are still kept.";
    const lines = wrap(why, screen.columns - 2).map((text) => line(span(`  ${text}`)));
    return [title, folder(checkout.dir), ...lines];
  }
  if (!isRunning(row.project)) {
    return [
      title,
      ...startLines(row.project, state, screen, detail, places),
      ...(row.family && row.below === undefined
        ? [worktreesLine(row.family, state, detail, room)]
        : worktreeLines(checkout, detail)),
      ...scheduleLines(checkout, state, screen, detail),
      ...finishedLines(row.project, state, detail, room),
      ...loginLines(checkout, state, detail, room),
    ];
  }
  const { install } = checkout.run ?? {};
  if (row.project.state === "installing" && install) {
    const words = installingWords(mainOf(checkout, state.status));
    return [
      title,
      ...wrap(words, screen.columns - 2).map((each) => line(span(`  ${each}`))),
      detail("Installs", typed(install.command)),
      detail("Starts", typed(install.next.command), ", after that"),
      ...places,
    ];
  }
  if (isRestarting(state, row.project)) {
    const { run, restart, lastRun } = checkout;
    const how = run?.start ?? restart?.start ?? lastRun;
    const extras = (how?.extras ?? []).map(({ name }) => clean(name));
    const beside = extras.length > 0 ? `, with ${someOf(extras, Math.floor(room / 3))}` : "";
    const words = "Starts again with the same command. Open pages wait for it.";
    return [
      title,
      ...wrap(words, screen.columns - 2).map((text) => line(span(`  ${text}`))),
      ...(how ? [detail("Runs", typed(how.command), beside)] : []),
      ...places,
    ];
  }
  if (row.project.wrongPort) return [title, ...wrongPortLines(row.project, state, screen)];
  const addresses = checkout.ports.map((each, i) =>
    detail(
      i === 0 ? "Address" : "",
      address(checkout, each.publicPort),
      addressNote(checkout, each, state, room),
    ),
  );
  const servers = checkout.ports.map((each) => `127.0.0.1:${each.privatePort}`);
  const inBackground = checkout.run?.background === true;
  const startedAt = checkout.run?.startedAt ?? screen.now;
  return [
    title,
    detail("Window", windowText(checkout, room)),
    ...addresses,
    ...places,
    screen.columns < WIDE_COLUMNS
      ? detail(
          "Started",
          `${capital(ago(startedAt, screen.now))}, ${inBackground ? "in the background" : "in a terminal"}`,
        )
      : detail(
          "Server",
          `${someOf(servers, room - 27)}, ${inBackground ? "started in the background" : "in a terminal"}`,
        ),
    ...alongsideLines(row.project, state, detail, room),
    ...(extra.uses ? usageLines(row.project, state, screen, detail, room) : []),
    ...(extra.branch ? worktreeLines(checkout, detail) : []),
    ...(extra.branch ? scheduleLines(checkout, state, screen, detail) : []),
    ...loginLines(checkout, state, detail, room),
    ...idleLines(row.project, state, screen, detail),
  ];
}

/** About stopped worktrees whose project has no line with them. */
function familyLines({ family }: FamilyRow, state: State, screen: Screen, detail: Detail): Line[] {
  const room = screen.columns - 2 - LABEL_WIDTH;
  const { dir, name, worktrees } = family;
  const names = worktrees.map(({ checkout }) => clean(shortName(checkout.name, name)));
  const title = `${counted(worktrees.length, "worktree")} of ${clean(name)}`;
  const last = Math.max(...worktrees.map(({ checkout }) => lastUsed(checkout)));
  return [
    line(bold(`  ${cut(title, screen.columns - 2)}`)),
    detail(names.length === 1 ? "Name" : "Names", someOf(names, room)),
    detail("Project", shortPath(tilde(dir, screen.homeDir), room)),
    ...(last > 0 ? [detail("Last run", capital(ago(last, screen.now)))] : []),
    worktreesLine(family, state, detail, room),
  ];
}

/** "6 stopped. 5 are finished: their work is in main. They start with dev:local" */
function worktreesLine(family: Family, state: State, detail: Detail, room: number): Line {
  const finished = finishedIn(family, state);
  const main = state.status?.projects.find(({ checkout }) => checkout.dir === family.dir)?.checkout;
  const start = main ? worktreesStart(main) : null;
  const they = family.worktrees.length === 1 ? "It starts" : "They start";
  const parts = (withWhy: boolean, withStart = true) => {
    const { length } = finished;
    const why = withWhy ? whereWorkIs(finished) : null;
    return [
      `${family.worktrees.length} stopped`,
      ...(length > 0
        ? [`${length} ${length === 1 ? "is" : "are"} finished${why === null ? "" : `: ${why}`}`]
        : []),
      ...(start === null || !withStart ? [] : [start.replace("start", they)]),
    ].join(". ");
  };
  // What it says about finished ones goes first: how they start is in the setup, too.
  const all = [parts(true), parts(false), parts(true, false)];
  return detail("Worktrees", all.find((one) => width(one) <= room) ?? parts(false, false));
}

/** "their work is in main". Null when that isn't the same for all of them. */
function whereWorkIs(finished: Finished[]): string | null {
  const [main, ...others] = new Set(finished.map((each) => each.main));
  if (main === undefined || others.length > 0) return null;
  const whose = finished.length === 1 ? "its" : "their";
  return main === null
    ? `${whose} work was pushed and ${whose} remote ${finished.length === 1 ? "branch is" : "branches are"} gone`
    : `${whose} work is in ${clean(main)}`;
}

/** That its finished worktrees are cleaned up by themselves, and when that was. */
function scheduleLines(
  { dir, mainDir }: Checkout,
  state: State,
  { now }: Screen,
  detail: Detail,
): Line[] {
  const schedule = mainDir === undefined ? scheduleOf(state, dir, now) : null;
  if (!schedule) return [];
  return [detail("Clean up", schedule.words, "", schedule.isBroken ? { color: "yellow" } : {})];
}

/** Why it counts as finished. */
function finishedLines(project: ProjectStatus, state: State, detail: Detail, room: number): Line[] {
  const finished = finishedOf(state, project);
  const why = finished && whereWorkIs([finished]);
  if (!why) return [];
  const all = `${capital(why)}, and nothing in it is unsaved`;
  return [detail("Finished", width(all) <= room ? all : capital(why))];
}

/** Which app it is, and that plain localhost leads there too, as far as there is room. */
function addressNote(
  checkout: Checkout,
  { app, publicPort }: PortMapping,
  { status }: State,
  room: number,
): string {
  const name = checkout.ports.length > 1 ? `  ${start(clean(app), 20)}` : "";
  const isOurs = status?.ports.some(
    ({ port, holder }) => port === publicPort && holder.kind === "proxy",
  );
  if (!status || !isOurs || plainName(status, publicPort) !== checkout.name) return name;
  const free = room - width(address(checkout, publicPort));
  const notes = [`${name}, and plain localhost:${publicPort}`, `${name}, and plain localhost`];
  // The port says which app it is, too.
  notes.push(", and plain localhost");
  return notes.find((note) => width(note) <= free) ?? name;
}

/** What it uses, when the list has no column for all of that. */
function usageLines(
  { usage }: ProjectStatus,
  state: State,
  screen: Screen,
  detail: Detail,
  room: number,
): Line[] {
  if (!state.measured || columnsFor(state, screen).cpu !== null) return [];
  // The line stays, so that nothing below it moves.
  if (!usage) return [detail("Uses", UNKNOWN)];
  const cpu = usage.cpu === null ? "" : `, ${share(usage)} CPU`;
  const uses = `${memory(usage.memory)} of memory${cpu}`;
  const all = `${uses}, with everything it started`;
  return [detail("Uses", width(all) <= room ? all : uses)];
}

/** What happens when the person logs in, if this one was chosen for that. */
function loginLines(
  { autostart }: Checkout,
  { status }: State,
  detail: Detail,
  room: number,
): Line[] {
  if (!autostart) return [];
  const isOff = status?.loginItemOff === true;
  const [long, short] = isOff
    ? ["turned off in System Settings › General › Login Items", "turned off in macOS’s Login Items"]
    : ["starts by itself, and stays on until you stop it", "starts by itself, and stays on"];
  const style: Style = isOff ? { color: "yellow" } : {};
  return [detail("At login", width(long) <= room ? long : short, "", style)];
}

/** Where it answers instead, and what puts it right: a key, or else a portmates.json. */
function wrongPortLines(
  { checkout, wrongPort }: ProjectStatus,
  state: State,
  screen: Screen,
): Line[] {
  if (!wrongPort) return [];
  const { expected, found, usual, file, config, shared, isGuess, choose, isSet } = wrongPort;
  const room = screen.columns - 2;
  const text = (words: string, style: Style = {}) =>
    wrap(words, room).map((each) => line(span(`  ${each}`, style)));
  const said = wrap(
    `It answers on ${portWords(found)}, but Portmates expects it on ${either(expected)}.`,
    room - 2,
  ).map((each, i) =>
    line(
      span(i === 0 ? "  ▲ " : "    ", { color: "yellow" }),
      span(each, { bold: true, color: "yellow" }),
    ),
  );
  // In the search, enter does the same.
  const change = choices(state).setPort;
  if (isSet) {
    const how = checkout.run?.background
      ? "Press enter to start it again."
      : "Stop it in its terminal and start it there again.";
    return [
      ...said,
      ...text(`Port ${usual ?? found[0]} is set by now, and counts from its next start. ${how}`),
    ];
  }
  if (choose && !isGuess) {
    const how = change ? ` Press enter to set it to ${choose.port}.` : "";
    const why =
      usual === undefined
        ? "Its address doesn’t work until Portmates knows the right port."
        : `Its usual port is probably ${usual}: another project has that one, so it took the next.`;
    return [...said, ...text(`${why}${how}`)];
  }
  const dir = tilde(file.slice(0, file.lastIndexOf("/")) || "/", screen.homeDir);
  const whose = shared ? " (the main checkout’s, which its worktrees use too)" : "";
  // With one port, only a file that names it keeps that from being set with a key.
  const why =
    !choose && checkout.ports.length === 1
      ? "Its portmates.json says so, and that counts first. Put this in it"
      : "Its address doesn’t work until Portmates knows the right port. Put this in portmates.json";
  return [
    ...said,
    ...text(`${why}, in ${dir}${whose}, then stop and start it:`),
    BLANK,
    ...text(clean(config), { color: "cyan" }),
    ...(isGuess
      ? text("Check which port belongs to which app first: that is a guess.", { faint: true })
      : []),
  ];
}

/** For how long nobody has used it, or that it doesn't matter. */
function idleLines(
  { checkout, unusedSince }: ProjectStatus,
  { status }: State,
  { now }: Screen,
  detail: Detail,
): Line[] {
  const hours = status?.idleHours;
  // One that starts at login has a line that says it.
  if (!hours || !checkout.run?.background || checkout.autostart) return [];
  if (checkout.keepOn) return [detail("Stays on", "until you stop it")];
  if (unusedSince === undefined) return [];
  const rest = unusedSince + hours * 3_600_000 - now;
  const when = rest > 0 ? `in ${left(rest)}` : "any moment now";
  return [detail("Unused", `for ${lasting(now - unusedSince)}. It stops by itself ${when}.`)];
}

/** What started with it, or only what of that has ended. */
function alongsideLines(
  { checkout, hasOutput }: ProjectStatus,
  state: State,
  detail: Detail,
  room: number,
): Line[] {
  const extras = checkout.run?.extras ?? [];
  if (extras.length === 0) return [];
  const named = (which: string) =>
    extras.filter(({ state }) => state === which).map(({ name }) => clean(name));
  const failed = named("failed");
  const ended = named("ended");
  if (failed.length + ended.length === 0) {
    return [detail("Alongside", someOf(named("running"), room))];
  }
  const parts = [
    ...(failed.length > 0 ? [`${joined(failed)} ended with an error`] : []),
    ...(ended.length > 0 ? [`${joined(ended)} ended`] : []),
  ].join(", ");
  if (failed.length === 0) return [detail("Alongside", parts)];
  const why = hasOutput && state.search === null ? ". Press o to see why." : "";
  const text = parts + (width(parts + why) <= room ? why : "");
  return [detail("Alongside", text, "", { color: "yellow" })];
}

/** What was chosen for the worktrees of a main checkout: "start with dev:local". Null: nothing. */
export const worktreesStart = ({ mainDir, worktreeScript }: Checkout): string | null =>
  mainDir !== undefined || worktreeScript === undefined
    ? null
    : `start with ${clean(worktreeScript)}`;

function worktreeLines(checkout: Checkout, detail: Detail): Line[] {
  const start = worktreesStart(checkout);
  const installs = checkout.mainDir === undefined && checkout.installInWorktrees === true;
  if (!installs) return start === null ? [] : [detail("Worktrees", start)];
  const words = start === null ? " when they start" : `, and ${start}`;
  return [detail("Worktrees", `install their packages${words}`)];
}

/** That a worktree doesn't have the script that was chosen for it, so nothing starts there. */
function missingLines({ worktreeChoice }: ProjectStatus, state: State, room: number) {
  if (!worktreeChoice?.isMissing) return [];
  const { script, main: name } = worktreeChoice;
  const said =
    `${clean(name)}’s worktrees start with ${clean(script)}, and this one doesn’t have ` +
    "that script.";
  const main = state.status?.projects.find((project) => project.checkout.name === name)?.checkout;
  const command = (main?.setup?.start ?? main?.lastRun)?.command;
  // "dev" of "bun run dev", which is how a script is started.
  const usual = command?.length === 3 && command[1] === "run" ? command[2] : undefined;
  const other = usual === undefined || usual === script ? "anything else" : clean(usual);
  // In the search, e is only a letter.
  const how = state.search === null ? " Press e to choose what starts here." : "";
  return [
    ...wrap(said, room - 2).map((each, i) =>
      line(span(`${i === 0 ? "  ▲" : "   "} ${each}`, { color: "yellow" })),
    ),
    ...wrap(`It isn’t started with ${other} instead.${how}`, room).map((each) =>
      line(span(`  ${each}`)),
    ),
  ];
}

/** How a project that isn't running can be started, and how that went the last time. */
function startLines(
  project: ProjectStatus,
  state: State,
  screen: Screen,
  detail: Detail,
  /** Where it is: the folder, and its branch. */
  places: Line[],
): Line[] {
  const { checkout, start: how, hasOutput, worktreeChoice } = project;
  const { dir, lastRun } = checkout;
  const room = screen.columns - 2 - LABEL_WIDTH;
  const failedText = ({ startedAt, endedAt }: LastRun) => {
    const when =
      endedAt === undefined
        ? `, started ${ago(startedAt, screen.now)}`
        : ` ${ago(endedAt, screen.now)}`;
    const failed = `Ended with an error${when}`;
    // In the search, o is only a letter.
    const why = hasOutput && state.search === null ? ". Press o to see why." : "";
    return failed + (width(failed + why) <= room ? why : "");
  };
  const lines: Line[] = [];
  if (how) {
    let where = "";
    if (how.cwd !== dir) {
      where = `, in ${shortPath(tilde(how.cwd, screen.homeDir), Math.floor(room / 2))}`;
    }
    if (how.guessed) where = ", from its package.json";
    if (how.from === "main") {
      where = `, as ${cut(clean(mainName(checkout, state.status)), Math.floor(room / 3))} is started`;
    }
    if (how.from === "worktrees" && worktreeChoice) {
      where = `, chosen for ${cut(clean(worktreeChoice.main), Math.floor(room / 3))}’s worktrees`;
    }
    const extras = (how.extras ?? []).map(({ name }) => clean(name));
    if (extras.length > 0) where = `, with ${someOf(extras, Math.floor(room / 3))}${where}`;
    lines.push(detail("Starts", typed(how.command), where), ...places);
  } else if (worktreeChoice?.isMissing) {
    lines.push(...missingLines(project, state, screen.columns - 2), ...places);
  } else if (lastRun) {
    // It ran before, so only a folder that is gone keeps it from doing so again.
    lines.push(...places, detail("Start it", "Not possible: the folder it ran in is gone"));
  } else {
    const where = room >= 52 ? ", in that folder" : "";
    lines.push(...places, detail("Start it", `${BY_HAND}${where}`));
  }
  if (lastRun) {
    let ran = capital(ago(lastRun.endedAt ?? lastRun.startedAt, screen.now));
    if (project.state === "failed") ran = failedText(lastRun);
    else if (wasIdle(checkout)) ran = unusedText(lastRun, screen.now, room);
    lines.push(detail("Last run", ran));
  }
  return lines;
}

/** It was stopped because nobody used it. */
function unusedText({ endedAt, idleHours: hours }: LastRun, now: number, room: number): string {
  const when = endedAt === undefined ? "" : ` ${ago(endedAt, now)}`;
  const why =
    hours === undefined
      ? "because nobody used it"
      : `after ${hours} hour${hours === 1 ? "" : "s"} without use`;
  const all = `Stopped${when}, ${why}`;
  return width(all) <= room ? all : `Stopped${when}, unused`;
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const BY_HAND = "portmates run -- <its dev command>";

function windowText(checkout: Checkout, room: number): string {
  const own = ", with its own sign-ins";
  const all = localhosts(checkout);
  if (width(all + own) <= room) return all + own;
  const hosts = checkout.ports.map((each) => `localhost:${each.publicPort}`);
  return someOf(hosts, room);
}

/** Null when the line with the keys is the whole question. */
function questionLines(question: Question, state: State, screen: Screen): Line[] | null {
  const room = screen.columns - 2;
  const text = (words: string, style: Style = {}) =>
    wrap(words, room).map((each) => line(span(`  ${each}`, style)));
  const red: Style = { bold: true, color: "red" };

  if (question.kind === "start" && question.install) {
    const { title, why, command, note } = installWords(question, question.install);
    return [
      ...text(title, { bold: true }),
      ...text(why),
      BLANK,
      ...text(command, { color: "cyan" }),
      BLANK,
      ...text(note, { faint: true }),
    ];
  }
  if (question.kind === "stopProgram") return programQuestion(question.row, screen, text, red);
  if (question.kind === "move") return moveQuestion(question, screen, text);
  if (question.kind === "setAutostart") return loginQuestion(question, text);
  if (question.kind === "setPort") return portQuestion(question, text);
  if (question.kind === "cleanUp") return cleanUpQuestionLines(question, screen);
  if (isCleanUp(question)) return decisionLines(question, screen);
  if (question.kind === "clear") return clearQuestion(question, state, screen, text, red);
  if (question.kind === "forget") {
    const { name, dir } = question.checkout;
    const deleted = "Its browser profile is deleted, with every sign-in in its project window.";
    if (question.gone) {
      return [
        ...text(`Forget ${clean(name)}?`, red),
        ...text(deleted),
        BLANK,
        ...text("If its folder is on a disk that isn’t plugged in, keep it for now.", {
          faint: true,
        }),
      ];
    }
    return [
      ...text(`Forget ${clean(name)}?`, red),
      ...text(deleted),
      ...text(`The project’s own files stay, in ${tilde(dir, screen.homeDir)}.`),
    ];
  }
  return null;
}

const IF_UNPLUGGED = "If a folder is on a disk that isn’t plugged in, keep them for now.";

function clearQuestion(
  question: ClearAction,
  state: State,
  screen: Screen,
  text: (words: string, style?: Style) => Line[],
  red: Style,
): Line[] {
  const { checkouts, finished } = question;
  const gone = checkouts
    .filter((checkout) => !finished.includes(checkout))
    .map(({ name }) => clean(name));
  const title = text(`Forget ${whatIsCleared(question)}?`, red);
  const goneNames =
    gone.length > NAMED
      ? `${gone.slice(0, NAMED).join(", ")} and ${gone.length - NAMED} more`
      : joined(gone);
  if (finished.length === 0) {
    return [
      ...title,
      ...text(goneNames),
      ...text("Their sign-ins and kept output are deleted."),
      BLANK,
      ...text(IF_UNPLUGGED, { faint: true }),
    ];
  }

  const one = finished.length === 1;
  const found = finished.flatMap(({ name }) => state.status?.finished?.get(name) ?? []);
  const why = whereWorkIs(found) ?? "their work is in main or was pushed";
  const reason = one
    ? `${why}, nothing in it is unsaved, and it wasn’t started for 2 days.`
    : `${why}, nothing in them is unsaved, and none was started for 2 days.`;
  const names = finishedNames(finished, state, screen);
  if (gone.length === 0) {
    return [
      ...title,
      ...names.flatMap((each) => text(each)),
      ...text(
        `Portmates deletes ${one ? "its" : "their"} sign-ins and kept output. ` +
          `${one ? "Its folder and branch" : "Their folders and branches"} stay.`,
      ),
      BLANK,
      ...text(capital(reason), { faint: true }),
    ];
  }
  return [
    ...title,
    ...names.flatMap((each) => text(`Finished, of ${each}`)),
    ...text(`Folder gone: ${goneNames}`),
    ...text("Portmates deletes their sign-ins and kept output. Folders and branches stay."),
    BLANK,
    ...text(`The finished ${one ? "one" : "ones"}: ${reason}`, { faint: true }),
    ...text(IF_UNPLUGGED, { faint: true }),
  ];
}

/** "shop: fix-login and party-supplies" for each project, with as many names as there is room for. */
function finishedNames(finished: Checkout[], state: State, screen: Screen): string[] {
  const byProject = new Map<string, string[]>();
  for (const checkout of finished) {
    const main = mainName(checkout, state.status);
    byProject.set(main, [...(byProject.get(main) ?? []), clean(shortName(checkout.name, main))]);
  }
  const first = (count: number): string[] => {
    let left = count;
    const lines: string[] = [];
    for (const [main, names] of byProject) {
      const shown = names.slice(0, left);
      left -= shown.length;
      if (shown.length === 0) break;
      const more = finished.length - count;
      const isLast = left === 0 && more > 0;
      const words = isLast ? `${shown.join(", ")} and ${more} more` : joined(shown);
      lines.push(`${clean(main)}: ${words}`);
    }
    return lines;
  };
  const limit = Math.max(1, Math.floor(screen.rows / 4) - 1);
  // The longest way in which one of these lines begins.
  const room = screen.columns - 2 - "Finished, of ".length;
  for (let count = finished.length; count > 1; count -= 1) {
    const lines = first(count);
    if (lines.flatMap((each) => wrap(each, room)).length <= limit) return lines;
  }
  return first(1);
}

/** Only for the first one: it adds Portmates to what macOS starts. */
function loginQuestion(
  { checkout }: AutostartAction,
  text: (words: string, style?: Style) => Line[],
): Line[] {
  const name = clean(checkout.name);
  return [
    ...text(`Start ${name} when you log in?`, { bold: true }),
    ...text(
      "This adds Portmates to the login items of this Mac. When you log in, it starts the " +
        "projects you chose here and ends.",
    ),
    ...text(`${name} then also stays on when nobody uses it.`),
    BLANK,
    ...text(
      "To undo it, press l again. macOS lists it in System Settings › General › Login Items.",
      {
        faint: true,
      },
    ),
  ];
}

function portQuestion(
  { checkout, port, owner, isSet }: PortAction,
  text: (words: string, style?: Style) => Line[],
): Line[] {
  const name = clean(checkout.name);
  const then = `Then it is at ${address(checkout, port)}`;
  const restarts = `It stops and starts again in the background. ${then}`;
  if (isSet) {
    return [...text(`Start ${name} again on port ${port}?`, { bold: true }), ...text(restarts)];
  }
  return [
    ...text(`Set ${clean(owner)} to port ${port}?`, { bold: true }),
    ...(owner === checkout.name
      ? []
      : text(`That is the main checkout of ${name}, which follows its port.`)),
    ...text("Portmates remembers it, and writes nothing into the project’s folder."),
    ...text(
      checkout.run?.background
        ? restarts
        : `It runs in a terminal, so stop it there and start it again. ${then}`,
    ),
  ];
}

function moveQuestion(
  { row, checkout, start: how }: MoveAction,
  screen: Screen,
  text: (words: string, style?: Style) => Line[],
): Line[] {
  const name = clean(checkout.name);
  const { program, ports } = row;
  const extras = (how.extras ?? []).map((extra) => clean(extra.name));
  const beside = extras.length > 0 ? `, with ${joined(extras)}` : "";
  const where = how.cwd === checkout.dir ? "" : `, in ${tilde(how.cwd, screen.homeDir)}`;
  const url = address(checkout, checkout.ports[0]?.publicPort ?? 0);
  return [
    ...text(`Move ${name} to Portmates?`, { bold: true }),
    ...text(
      `This stops ${clean(program.command)}, process ${program.pid}, and starts ${name} again ` +
        "in the background with:",
    ),
    ...text(`${clean(typed(how.command))}${beside}${where}`, { color: "cyan" }),
    ...text(
      `Whatever it is doing now ends. Then it is at ${url}, and ${portWords(ports)} ` +
        `${ports.length === 1 ? "is" : "are"} free for your other projects.`,
    ),
  ];
}

function programQuestion(
  { name, program, ports }: ProgramRow,
  screen: Screen,
  text: (words: string, style?: Style) => Line[],
  red: Style,
): Line[] {
  const dir = program.dir === null ? null : tilde(program.dir, screen.homeDir);
  return [
    ...text(`Stop ${clean(name)}?`, red),
    ...text(
      `Portmates didn’t start it: ${clean(program.command)}, process ${program.pid}` +
        `${dir === null ? "" : `, in ${dir}`}.`,
    ),
    ...text(`Whatever it is doing ends. This frees ${portWords(ports)} for your other projects.`),
    BLANK,
    ...text(
      `To run it again: ${dir === null ? `${BY_HAND}, in its folder` : `cd ${shellPath(dir)} && ${BY_HAND}`}`,
      { faint: true },
    ),
  ];
}

function keyLines(state: State, screen: Screen, withDetails: boolean): Line[] {
  const { columns } = screen;
  const { question } = state;
  if (question?.kind === "forget") {
    return flow([key("y", "forget it"), key("esc", "keep it")], columns);
  }
  if (question?.kind === "start" && question.install) {
    const { main } = question.install;
    const always = main === null ? [] : [key("a", `always do that for ${clean(main)}’s worktrees`)];
    return flow([key("y", "install and start"), ...always, key("esc", "don’t")], columns);
  }
  if (question?.kind === "start") {
    const { checkout, start: how } = question;
    // The folder is in the details, unless there is no room for those.
    const inDetails = withDetails && how.cwd === checkout.dir;
    const where = inDetails ? "" : ` in ${tilde(how.cwd, screen.homeDir)}`;
    const extras = (how.extras ?? []).map(({ name }) => clean(name));
    const beside = extras.length > 0 ? `, and ${joined(extras)} alongside` : "";
    const command = `${clean(typed(how.command))}${where}${beside}`;
    const words = `Start ${clean(checkout.name)} with ${command}?`;
    return asked(words, { bold: true }, [key("y", "start it"), key("esc", "cancel")], screen);
  }
  if (question?.kind === "clear") {
    const which = question.checkouts.length === 1 ? "it" : "them";
    return flow([key("y", `forget ${which}`), key("esc", `keep ${which}`)], columns);
  }
  if (question && isCleanUp(question)) return answerKeys(question, columns);
  if (question?.kind === "setAutostart") {
    return flow([key("y", "start it at login"), key("esc", "not now")], columns);
  }
  if (question?.kind === "setPort") {
    let yes = "set it";
    if (question.checkout.run?.background) yes = "set it and restart";
    if (question.isSet) yes = "start it again";
    return flow([key("y", yes), key("esc", "leave it as it is")], columns);
  }
  if (question?.kind === "stopAll") {
    const words = `Stop ${allOf(question.checkouts)} projects? r starts them again later.`;
    const answers = [key("y", "stop them"), key("esc", "keep them running")];
    return asked(words, { bold: true, color: "red" }, answers, screen);
  }
  if (question?.kind === "move") {
    return flow([key("y", "move it"), key("esc", "leave it as it is")], columns);
  }
  const answers = [key("y", "stop it"), key("esc", "keep it running")];
  if (question?.kind === "stopProgram") return flow(answers, columns);
  if (question) {
    const words = `Stop ${clean(question.checkout.name)} and everything it started?`;
    return asked(words, { bold: true, color: "red" }, answers, screen);
  }

  const found = choices(state);
  const row = selectedRow(state);
  const failed = row?.kind === "project" && row.project.state === "failed";
  let enter = found.open ? "open window" : null;
  if (found.start) enter = failed ? "start again" : "start";
  if (found.setPort) enter = found.setPort.isSet ? "start again" : `set port ${found.setPort.port}`;
  const keys: Span[][] = [];
  if (state.search !== null) {
    if (groups(state).length > 0) keys.push(key("↑↓", "choose"));
    if (enter) keys.push(key("enter", enter));
    keys.push(key("esc", "clear search"));
    return flow(keys, columns);
  }
  const { setDefault, resume, autostart, clear } = found;
  if (resume) {
    const { length } = resume.checkouts;
    keys.push(key("r", length === 1 ? "start that one" : `start those ${length}`));
  }
  if (enter) keys.push(key("enter", enter));
  if (found.unfold) keys.push(key("→", `show ${whichWorktrees(row, found.unfold)}`));
  if (found.fold) {
    const which = found.fold.isOpen ? whichWorktrees(row, found.fold) : "this worktree";
    keys.push(key("←", `hide ${which}`));
  }
  if (found.cleanedUp) keys.push(key("v", "cleaned up"));
  if (found.keepOn && row?.kind === "project" && !isRunning(row.project)) {
    keys.push(key("i", found.keepOn.keepOn ? "keep it on from now on" : KEEPS_OFF));
  }
  if (found.move) keys.push(key("m", "move it to Portmates"));
  if (found.stop) keys.push(key("x", found.stop.kind === "stopProgram" ? "stop it" : "stop"));
  if (found.restart) keys.push(key("R", "restart"));
  if (found.output !== null) keys.push(key("o", "output"));
  if (setDefault) {
    const { name, ports } = setDefault;
    const what = ports.length === 1 ? `localhost:${ports[0]}` : `its ${ports.length} ports`;
    keys.push(key("u", `${name === null ? "stop sending" : "send"} ${what} here`));
  }
  if (found.setup) keys.push(key("e", "setup"));
  if (autostart) {
    keys.push(key("l", autostart.autostart ? "start at login" : "don’t start at login"));
  }
  if (found.forget) keys.push(key("f", "forget"));
  if (found.search) keys.push(key("/", "search"));
  /** How many of the keys come before the one that has a line in the details. */
  let before = keys.length;
  if (found.keepOn && row?.kind === "project" && isRunning(row.project)) {
    keys.push(key("i", found.keepOn.keepOn ? "keep it on" : KEEPS_OFF));
  } else before = 0;
  if (found.toggleStopped) keys.push(key("s", state.showAll ? "show fewer" : "show all"));
  if (clear) keys.push(key("c", clearWords(clear)));
  if (found.stopAll) keys.push(key("X", "stop all"));
  keys.push(key("q", "quit"));
  const lines = flow(keys, columns);
  if (before === 0 || lines.length === 1) return lines;
  // It begins a line, unless that takes another one.
  const apart = [...flow(keys.slice(0, before), columns), ...flow(keys.slice(before), columns)];
  return apart.length > lines.length ? lines : apart;
}

const KEEPS_OFF = "let it stop when unused";

function whichWorktrees(row: Row | null, { worktrees, isOpen }: Family): string {
  const what = worktrees.length === 1 ? "worktree" : "worktrees";
  if (row?.kind === "project") {
    if (row.below === undefined) return `its ${what}`;
    if (!isOpen) return "the others";
  }
  return `${worktrees.length === 1 ? "this" : "these"} ${what}`;
}

function clearWords(question: Question): string {
  if (question.kind === "cleanUp") return `clean up ${question.finished.length} finished`;
  if (question.kind !== "clear") return "forget 1 gone";
  const { checkouts, finished } = question;
  if (finished.length === 0) return `forget ${allOf(checkouts)} gone`;
  const gone = checkouts.length - finished.length;
  return `clear ${finished.length} finished${gone > 0 ? ` and ${gone} gone` : ""}`;
}

export const key = (name: string, does: string): Span[] => [bold(name), faint(` ${does}`)];

/** A question with its answers: next to it, or below it when that is too long. */
function asked(words: string, style: Style, answers: Span[][], { columns, rows }: Screen): Line[] {
  const lines = wrap(words, columns - 2);
  if (lines.length === 1) return flow([[span(words, style)], ...answers], columns);
  // The answers have to stay on the screen, however long it is.
  return [
    ...shorten(lines, Math.floor(rows / 2), columns).map((each) => line(span(`  ${each}`, style))),
    ...flow(answers, columns),
  ];
}

/** Puts the parts next to each other, and on a new line when they don't fit. */
export function flow(parts: Span[][], columns: number): Line[] {
  const lines: Span[][][] = [];
  let used = 0;
  for (const part of parts) {
    const last = lines.at(-1);
    used += 3 + lineWidth(part);
    if (last && used <= columns) last.push(part);
    else {
      lines.push([part]);
      used = 2 + lineWidth(part);
    }
  }
  // The last one isn't left alone: it takes the one before it along.
  const [before, last] = lines.slice(-2);
  const along = before && last?.length === 1 && before.length > 2 ? before.at(-1) : undefined;
  if (along && last?.[0] && 5 + lineWidth(along) + lineWidth(last[0]) <= columns) {
    before?.pop();
    last.unshift(along);
  }
  return lines.map((each) =>
    line(...each.flatMap((part, i) => [span(i === 0 ? "  " : "   "), ...part])),
  );
}

export function messageLines({ text, error, command }: Message, screen: Screen): Line[] {
  const limit = Math.max(1, Math.floor(screen.rows / 3));
  if (command !== undefined) return commandLines(text, clean(command), limit, screen);
  const lines = shorten(wrap(plain(text), screen.columns - 2), limit, screen.columns);
  return lines.map((each, i) =>
    error && i === 0 ? line(span("▲ ", { color: "yellow" }), bold(each)) : line(bold(`  ${each}`)),
  );
}

/** Why it can't be done yet, and behind that the command to run first. */
function commandLines(text: string, command: string, limit: number, screen: Screen): Line[] {
  const room = screen.columns - 2;
  const red: Style = { color: "red" };
  const lines = wrap(plain(text), room);
  const last = lines.at(-1) ?? "";
  if (width(last) + 1 + width(command) <= room) {
    const before = lines.slice(0, -1).map((each) => line(span(`  ${each}`, red)));
    return [...before, line(span(`  ${last} `, red), bold(command))].slice(-limit);
  }
  const typedLines = wrap(command, room).map((each) => line(bold(`  ${each}`)));
  return [...lines.map((each) => line(span(`  ${each}`, red))), ...typedLines].slice(-limit);
}

const firstLine = (message: Message, screen: Screen): Line =>
  messageLines(message, { ...screen, rows: 3 })[0] ?? BLANK;

/** At most this many lines, with … where the rest was. */
function shorten(lines: string[], limit: number, columns: number): string[] {
  if (lines.length <= limit) return lines;
  const last = start(lines[limit - 1] ?? "", columns - 4);
  return [...lines.slice(0, limit - 1), `${last}…`];
}

// The way to the terminal

const COLORS = { red: 31, yellow: 33, cyan: 36 };

/** One line with its styles. The tint fills it to the edge. */
export function paint(
  { spans, selected }: Line,
  columns: number,
  withColor: boolean,
  tint: string | null,
): string {
  const background = withColor && selected && tint ? [tint] : [];
  let painted = "";
  for (const { text, bold, faint, underline, color } of spans) {
    const codes = [
      ...(bold ? ["1"] : []),
      ...(faint ? ["2"] : []),
      ...(underline ? ["4"] : []),
      ...(color && withColor ? [String(COLORS[color])] : []),
      ...background,
    ];
    painted += codes.length > 0 ? `\x1b[${codes.join(";")}m${text}\x1b[0m` : text;
  }
  const rest = columns - lineWidth(spans);
  if (rest <= 0) return painted;
  if (background.length > 0) return `${painted}\x1b[${tint}m${" ".repeat(rest)}\x1b[0m`;
  return `${painted}\x1b[K`;
}

/** The code for a background a little towards the text colour. */
export function tintCode(text: Rgb, background: Rgb, exact: boolean): string {
  const mixed = background.map((part, i) =>
    Math.round(part + ((text[i] ?? part) - part) * 0.12),
  ) as Rgb;
  return exact ? `48;2;${mixed.join(";")}` : `48;5;${nearest(mixed)}`;
}

/** In the 256 colours: the greys, or the 6 × 6 × 6 cube. The first 16 differ per theme. */
function nearest(color: Rgb): number {
  const steps = [0, 95, 135, 175, 215, 255];
  let best = 16;
  let least = Number.POSITIVE_INFINITY;
  const consider = (code: number, candidate: Rgb) => {
    const distance = candidate.reduce((sum, part, i) => sum + (part - (color[i] ?? 0)) ** 2, 0);
    if (distance < least) [best, least] = [code, distance];
  };
  for (let i = 0; i < 24; i += 1) consider(232 + i, [8 + i * 10, 8 + i * 10, 8 + i * 10]);
  for (const [r, red] of steps.entries())
    for (const [g, green] of steps.entries())
      for (const [b, blue] of steps.entries())
        consider(16 + 36 * r + 6 * g + b, [red, green, blue]);
  return best;
}
