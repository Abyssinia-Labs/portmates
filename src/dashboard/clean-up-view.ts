/** How the dashboard shows clean-up. */
import { basename, dirname } from "node:path";
import { HOUR } from "../clean-up/daily.ts";
import { KEPT_DAYS, type KeptItem, keptUntil } from "../clean-up/kept.ts";
import type { NeedsYou } from "../clean-up/records.ts";
import { dayOf, momentOf, partOfDay, whatWent, whyNeeded } from "../clean-up/words.ts";
import { joined } from "../commands/context.ts";
import {
  type CleanUpDecision,
  type CleanUpQuestion,
  type CleanUpRow,
  cleanUpChoices,
  cleanUpRows,
  goesIn,
  isCleanedUp,
  nameOfKept,
  needsRows,
  type Preview,
  problemsOf,
  selectedCleanUp,
} from "./clean-up.ts";
import { counted, isCleanUp, type State, shortName } from "./state.ts";
import { ago, clean, memory, someOf, width, wrap } from "./text.ts";
import {
  type Body,
  cut,
  flow,
  key,
  type Line,
  listLines,
  messageLines,
  type Screen,
  type Span,
  type Style,
  tilde,
  titleLine,
} from "./view.ts";

const span = (text: string, style: Style = {}): Span => ({ text, ...style });
const faint = (text: string): Span => span(text, { faint: true });
const bold = (text: string): Span => span(text, { bold: true });
const line = (...spans: Span[]): Line => ({ spans });
const YELLOW: Style = { color: "yellow" };
const RED: Style = { bold: true, color: "red" };
const BLANK: Line = { spans: [] };
const LABEL_WIDTH = 10;
const DAY_MS = 24 * 3600_000;

const branchesOf = (count: number, other = ""): string =>
  `${count} ${other}${count === 1 ? "branch" : "branches"}`;
const lineWidth = (spans: Span[]): number => spans.reduce((sum, { text }) => sum + width(text), 0);
const textLines = (words: string, room: number, style: Style = {}): Line[] =>
  wrap(words, room).map((each) => line(span(`  ${each}`, style)));

// The list of projects

/** What went in the last day, and who needs a person, above the list. */
export function noticeLines({ status }: State, { columns, now }: Screen): Line[] {
  if (!status?.cleanUps) return [];
  const lines: Line[] = [];
  const recent = status.cleanUps.reports.filter(
    (report) => now - report.at < DAY_MS && whatWent(report) !== "",
  );
  if (recent.length > 0) {
    const sum = (what: "worktrees" | "branches" | "freed") =>
      recent.reduce((total, report) => total + report[what], 0);
    const went = whatWent({ worktrees: sum("worktrees"), branches: sum("branches") });
    const when = partOfDay(Math.max(...recent.map(({ at }) => at)), now);
    const freed = sum("freed") >= 1_000_000 ? `, and freed ${memory(sum("freed"))}` : "";
    const short = `Cleaned up ${went}`;
    const long = when === null ? short : `${short} ${when}`;
    const words = [long + freed, long, short].find((each) => width(each) <= columns - 4);
    lines.push(line(span("  ✓ ", { color: "cyan" }), span(words ?? cut(short, columns - 4))));
  }
  const ask = (words: string, look: string) => {
    const spans = [span(`  ▲ ${words}`, YELLOW)];
    const hint = [span("   "), ...key("v", look)];
    if (lineWidth(spans) + lineWidth(hint) <= columns) spans.push(...hint);
    lines.push(line(...spans));
  };
  const { length } = needsRows(status);
  if (length > 0) {
    ask(
      length === 1 ? "1 worktree needs you" : `${length} worktrees need you`,
      length === 1 ? "look at it" : "look at them",
    );
  }
  if (problemsOf(status).length > 0) ask("Clean-up had a problem", "look at it");
  return lines;
}

/** How many worktrees of the project in this folder need a person. */
export const needing = ({ status }: State, dir: string): number =>
  status ? needsRows(status).filter(({ top }) => top === dir).length : 0;

/** When finished worktrees of this project are cleaned up. Null where they aren't. */
export function scheduleOf(
  { status }: State,
  dir: string,
  now: number,
): { words: string; isBroken: boolean } | null {
  if (!status || !isCleanedUp(status, dir)) return null;
  const report = status.cleanUps?.reports.find(({ top }) => top === dir);
  if (!report) return { words: `Once a day, at ${HOUR}:00`, isBroken: false };
  const isBroken = report.problems.length > 0;
  const words = `Once a day. Last time ${momentOf(report.at, now)}`;
  return { words: isBroken ? `${words}, with a problem` : words, isBroken };
}

// The question about one project

/** The lines around the question: a rule, and up to two lines of keys with one above. */
const AROUND = 4;
/** Where the columns begin when there is room, which is where they are in the list too. */
const COLUMNS = { size: 42, files: 52 };

export function cleanUpQuestionLines(
  question: CleanUpQuestion,
  { columns, rows }: Pick<Screen, "columns" | "rows">,
): Line[] {
  const { preview, isOn } = question;
  const room = columns - 2;
  const name = clean(question.name);
  const title = (words: string) => textLines(words, room, { bold: true });
  const finished = (count: number) => counted(count, "finished worktree");
  if (preview === undefined || typeof preview === "string") {
    return [
      ...title(`Clean up ${finished(question.finished.length)} of ${name}?`),
      BLANK,
      ...(preview === undefined
        ? textLines("Looking at what is in them…", room, { faint: true })
        : textLines(`It can’t be told what would go: ${clean(preview)}`, room, YELLOW)),
    ];
  }
  const { worktrees, branches, main } = preview;
  const staying = stayingLines(preview, name, room);
  if (!goesIn(preview)) return [...title(`Nothing of ${name} can go now.`), BLANK, ...staying];
  const isOne = worktrees.length === 1;
  const what =
    worktrees.length > 0 ? finished(worktrees.length) : branchesOf(branches.length, "local ");
  const back = `You can bring ${worktrees.length + branches.length === 1 ? "it" : "each one"} back for ${KEPT_DAYS} days. Nothing on GitHub changes.`;
  const says: Line[] = [];
  if (worktrees.length > 0) {
    const why = [
      `${isOne ? "Its" : "Their"} work is in ${clean(main)}`,
      `nothing in ${isOne ? "it" : "them"} is unsaved`,
      ...(worktrees.some(({ isFresh }) => isFresh)
        ? []
        : [`${isOne ? "it wasn’t" : "none was"} used for 2 days`]),
    ];
    says.push(...textLines(`${why.length === 2 ? why.join(", and ") : joinedAnd(why)}.`, room));
    const others =
      branches.length === 0
        ? ""
        : ` So ${branches.length === 1 ? "does" : "do"} ${branchesOf(branches.length, "other local ")} whose work is in ${clean(main)}.`;
    const folders = isOne
      ? "Its folder and local branch go"
      : "Their folders and local branches go";
    says.push(...textLines(`${folders}, packages too.${others} ${back}`, room));
  } else {
    says.push(
      ...textLines(
        `${isOnly(branches.length) ? "Its" : "Their"} work is in ${clean(main)}. ${back}`,
        room,
      ),
    );
  }
  const hint = isOn
    ? `Portmates does this once a day for ${name}. With y, it does it now.`
    : `With a, Portmates does this once a day for ${name}, and only asks about the others.`;
  const about = [
    ...title(`Clean up ${what} of ${name}?`),
    BLANK,
    ...says,
    ...(staying.length > 0 ? [BLANK, ...staying] : []),
    BLANK,
    ...textLines(hint, room, { faint: true }),
  ];
  if (worktrees.length === 0) return about;
  const free = rows - AROUND - about.length - 1;
  const table = tableLines(worktrees, name, room);
  const all = table.flat();
  if (all.length <= free) return [...about.slice(0, 2), ...all, BLANK, ...about.slice(2)];
  // Then without the columns, and without air.
  const names = worktrees.map((one) => clean(shortName(one.name, question.name)));
  const size = memory(worktrees.reduce((sum, one) => sum + one.size, 0));
  const kept = worktrees.filter(({ files }) => files.length > 0).length;
  const files =
    kept > 0 ? ` Files that only ${kept === 1 ? "one of them has" : "they have"} are kept.` : "";
  const short = [
    ...title(`Clean up ${what} of ${name}?`),
    ...textLines(someOf(names, room * 2), room),
    ...textLines(`That frees ${size}.${files}`, room),
    ...about.slice(2),
  ];
  return short.filter((each) => each.spans.length > 0);
}

const isOnly = (count: number): boolean => count === 1;

const joinedAnd = (parts: string[]): string =>
  `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;

function tableLines(worktrees: Preview["worktrees"], main: string, room: number): Line[][] {
  const names = worktrees.map(({ name }) => clean(shortName(name, main)));
  const longest = 2 + Math.max(...names.map(width));
  const isWide = room >= 90 && longest + 2 <= COLUMNS.size;
  const size = isWide ? COLUMNS.size : longest + 3;
  const at = isWide ? COLUMNS.files : size + "999 MB".length + 3;
  return worktrees.map((one, i) => {
    const spans = [span(`  ${names[i]}`.padEnd(size)), span(memory(one.size))];
    if (one.files.length === 0) return [line(...spans)];
    const left = room + 2 - at;
    if (left < 20) {
      return [line(...spans), ...textLines(`  ${keptWords(one.files, room - 2)}`, room, FAINT)];
    }
    spans.push(
      span(" ".repeat(Math.max(1, at - lineWidth(spans)))),
      faint(keptWords(one.files, left)),
    );
    return [line(...spans)];
  });
}

const FAINT: Style = { faint: true };

/** "its .env.local is kept", "its files in infra/keys are kept" or "its 7 files are kept" */
function keptWords(files: string[], room: number): string {
  const verb = files.length === 1 ? "is" : "are";
  const places = [...new Set(files.map((path) => dirname(path)))];
  const words = [`its ${whatIsIn(files)} ${verb} kept`];
  if (places.length === 1 && places[0] !== ".") {
    words.push(`its files in ${clean(places[0] ?? "")} are kept`);
  }
  words.push(`${counted(files.length, "file")} of its own ${verb} kept`);
  return words.find((each) => width(each) <= room) ?? cut(words.at(-1) ?? "", room);
}

/** ".convex and .wrangler in packages/web, and data at the top" */
export function whatIsIn(paths: string[]): string {
  const byPlace = new Map<string, string[]>();
  for (const path of paths) {
    const place = dirname(path);
    byPlace.set(place, [...(byPlace.get(place) ?? []), clean(basename(path))]);
  }
  const top = byPlace.get(".");
  byPlace.delete(".");
  const parts = [...byPlace].map(([place, names]) => `${joined(names)} in ${clean(place)}`);
  if (!top) return parts.join(", ");
  return parts.length === 0 ? joined(top) : `${parts.join(", ")}, and ${joined(top)} at the top`;
}

function stayingLines({ staying }: Preview, main: string, room: number): Line[] {
  return staying.flatMap(({ name, why }) => {
    const says = `▲ ${clean(shortName(name, main))} stays:`;
    return wrap(`${says} ${clean(why)}.`, room).map((each, i) =>
      i === 0 && each.startsWith(says)
        ? line(span(`  ${says}`, YELLOW), span(each.slice(says.length)))
        : line(span(`  ${each}`)),
    );
  });
}

// The other questions

export function decisionLines(
  question: Extract<CleanUpDecision, { kind: "stopAndClean" | "dropKept" }>,
  { columns, now }: Screen,
): Line[] {
  const room = columns - 2;
  if (question.kind === "dropKept") {
    const { item } = question;
    const lines = [
      ...textLines(`Delete ${nameOfKept(item)} for good? This can’t be undone.`, room, RED),
    ];
    if (item.kind === "branches") {
      return [...lines, ...textLines("Their work is in the main branch, which stays.", room)];
    }
    const files = item.own.length > 0 ? `This was only there: ${whatIsIn(item.own)}. ` : "";
    const commits =
      item.isIn === null
        ? "Its commits stay on their branch."
        : `Its work stays in ${clean(item.isIn)}.`;
    return [...lines, ...textLines(files + commits, room)];
  }
  const { programs, name, main } = question.needs;
  const one = programs.length === 1;
  const which = one ? "this program" : `these ${programs.length} programs`;
  const byName = new Map<string, number[]>();
  for (const each of programs) {
    byName.set(each.name, [...(byName.get(each.name) ?? []), each.pid]);
  }
  const since = momentOf(Math.min(...programs.map(({ startedAt }) => startedAt)), now);
  return [
    ...textLines(`Stop ${which} and clean up ${clean(name)}?`, room, { bold: true }),
    BLANK,
    ...[...byName].map(([program, pids]) => {
      const processes = `${pids.length === 1 ? "process" : "processes"} ${joined(pids.map(String))}`;
      const shown = cut(clean(program), Math.floor(room / 2));
      return line(span(`  ${shown}   `), faint(cut(processes, room - width(shown) - 3)));
    }),
    ...textLines(
      `Running since ${since}. What started ${one ? "it" : "them"} has ended.`,
      room,
      FAINT,
    ),
    BLANK,
    ...textLines(
      `Portmates didn’t start ${one ? "it" : "them"}. Whatever ${one ? "it is" : "they are"} doing ends.`,
      room,
    ),
    ...textLines(
      `The worktree’s work is in ${clean(main)}, and nothing in it is unsaved.`,
      room,
      FAINT,
    ),
  ];
}

export function answerKeys(
  question: Extract<
    CleanUpQuestion | CleanUpDecision,
    { kind: "cleanUp" | "stopAndClean" | "dropKept" }
  >,
  columns: number,
): Line[] {
  if (question.kind === "stopAndClean") {
    const which = question.needs.programs.length === 1 ? "it" : "them";
    return flow(
      [key("y", `stop ${which}, clean up`), key("esc", `leave ${which} running`)],
      columns,
    );
  }
  if (question.kind === "dropKept") {
    return flow([key("y", "delete it for good"), key("esc", "keep it")], columns);
  }
  const { preview, isOn, name, finished } = question;
  const which = finished.length === 1 ? "it" : "them";
  const isKnown = preview !== undefined && typeof preview !== "string";
  return flow(
    [
      ...(isKnown && goesIn(preview) ? [key("y", "clean up now")] : []),
      ...(isKnown && !isOn ? [key("a", `always, for ${clean(name)}`)] : []),
      key("f", `only forget ${which}`),
      key("esc", `leave ${which}`),
    ],
    columns,
  );
}

// The screen about clean-up

/** Fewer than this many lines about the selected row would move the list when it changes. */
const ABOUT_LINES = 6;
const LIST_LINES = 5;

/** Where the columns begin. Null for one that isn't there. */
interface At {
  name: number;
  why: number;
  last: number | null;
}

function columnsFor(rows: CleanUpRow[], { columns }: Screen): At {
  const why = columns >= 92 ? columns - 52 : columns - 30;
  const longest = Math.max(0, ...rows.map(({ project }) => width(clean(project))));
  // The project's name stands apart where that leaves enough for the worktree's.
  const name = columns >= 70 ? 4 + Math.min(longest, 14) + 2 : 4;
  return { name, why, last: columns >= 92 ? columns - 20 : null };
}

export function cleaningLines(state: State, screen: Screen): Line[] {
  const { columns, rows, now } = screen;
  const { status, question } = state;
  const all = status ? cleanUpRows(status) : [];
  const last = Math.max(0, ...(status?.cleanUps?.reports ?? []).map(({ at }) => at));
  const title = titleLine(
    "Clean up",
    last === 0 ? [] : [faint(`last time ${momentOf(last, now)}`)],
    screen,
  );
  const problems = (status ? problemsOf(status) : []).slice(0, 2).flatMap((problem) =>
    wrap(clean(problem), columns - 4)
      .slice(0, 3)
      .map((each, i) => line(span(`${i === 0 ? "  ▲ " : "    "}${each}`, YELLOW))),
  );
  const at = columnsFor(all, screen);
  const body: Body = { lines: [], selected: state.cleaning?.selected ?? null };
  const group = (kind: CleanUpRow["kind"], titles: [string, string, string]) => {
    const shown = all.filter((row) => row.kind === kind);
    if (shown.length === 0) return;
    if (body.lines.length > 0) body.lines.push({ line: BLANK });
    const [first, why, used] = titles;
    let words = `  ${first}`.padEnd(at.why) + why;
    if (at.last !== null) words = words.padEnd(at.last) + used;
    const heading = line(faint(words));
    body.lines.push({ line: heading, heading });
    for (const row of shown) body.lines.push({ line: rowLine(row, state, at, screen), id: row.id });
  };
  group("needs", ["Needs you", "Why it is still there", "Last used"]);
  const until = at.last === null ? "Can come back until" : "You can bring it back until";
  group("kept", ["Cleaned up", until, "Used"]);
  if (all.length === 0) {
    body.lines.push({
      line: line(faint(`  Nothing was cleaned up in the last ${KEPT_DAYS} days.`)),
    });
  }

  const row = selectedCleanUp(state);
  let about: Line[] = [];
  let keys = cleanUpKeys(state, columns);
  if (question && isCleanUp(question)) {
    about = question.kind === "cleanUp" ? [] : decisionLines(question, screen);
    keys = answerKeys(question, columns);
  } else if (row) about = aboutRow(row, state, screen);
  while (about.length < ABOUT_LINES) about.push(BLANK);
  const rule = line(faint("─".repeat(columns)));
  const below = [...(state.message ? messageLines(state.message, screen) : [rule]), ...keys];
  let middle = [rule, ...about];
  let above = [title, BLANK, ...problems, ...(problems.length > 0 ? [BLANK] : [])];
  const room = () => rows - above.length - middle.length - below.length;
  const enough = Math.min(LIST_LINES, body.lines.length);
  if (room() < enough) above = [title, ...problems.slice(0, 1)];
  // A question matters more than the list.
  if (room() < enough && !question) middle = [];
  if (room() < 1) middle = middle.slice(0, Math.max(2, middle.length + room() - 1));
  const list = listLines(body, Math.max(0, room()));
  while (list.length < room()) list.push(BLANK);
  return [...above, ...list, ...middle, ...below];
}

function rowLine(row: CleanUpRow, state: State, at: At, { columns, now }: Screen): Line {
  const selected = row.id === state.cleaning?.selected;
  const isNeeds = row.kind === "needs";
  const main: Style = isNeeds || selected ? {} : FAINT;
  const spans = [selected ? bold("› ") : span("  "), isNeeds ? span("▲ ", YELLOW) : faint("✓ ")];
  const until = (column: number) =>
    spans.push(span(" ".repeat(Math.max(0, column - lineWidth(spans)))));
  const isApart = at.name > 4;
  let name = isNeeds ? row.needs.name : row.item.kind === "worktree" ? row.item.name : null;
  if (name !== null && isApart) name = shortName(name, row.project);
  name ??= branchesOf(
    row.kind === "kept" && row.item.kind === "branches" ? row.item.branches.length : 0,
  );
  if (!isNeeds && row.item.kind === "branches" && !isApart) name = `${row.project}: ${name}`;
  if (isApart) {
    spans.push(span(cut(clean(row.project), at.name - 6), { ...main, bold: selected }));
    until(at.name);
  }
  spans.push(span(cut(clean(name), at.why - at.name - 1), { ...main, bold: selected }));
  until(at.why);
  const isBusy = state.busy.includes(row.id);
  const why = isNeeds ? clean(whyNeeded(row.needs)) : dayOf(keptUntil(row.item));
  const end = at.last ?? columns;
  spans.push(span(cut(isBusy ? "One moment…" : why, end - at.why - 1), main));
  if (at.last !== null) {
    until(at.last);
    const size = !isNeeds && row.item.kind === "worktree" ? memory(row.item.size) : "";
    spans.push(faint(isNeeds ? (row.needs.usedAt > 0 ? ago(row.needs.usedAt, now) : "") : size));
  }
  return { spans, selected };
}

function aboutRow(row: CleanUpRow, state: State, screen: Screen): Line[] {
  const room = screen.columns - 2 - LABEL_WIDTH;
  const detail = (label: string, value: string) =>
    line(faint(`  ${label.padEnd(LABEL_WIDTH)}`), span(cut(clean(value), room)));
  const text = (words: string) => textLines(words, screen.columns - 2, FAINT);
  if (row.kind === "needs") {
    const { needs } = row;
    return [
      line(bold(`  ${cut(clean(needs.name), screen.columns - 2)}`)),
      ...needsLines(needs, detail, room),
      detail("Folder", tilde(needs.dir, screen.homeDir)),
      BLANK,
      ...text(hintFor(needs)),
    ];
  }
  const { item } = row;
  const title = line(bold(`  ${cut(nameOfKept(item), screen.columns - 2)}`));
  if (item.kind === "branches") {
    const names = item.branches.map(({ name }) => clean(name));
    return [
      title,
      detail("Names", someOf(names, room)),
      detail("Project", tilde(item.mainDir, screen.homeDir)),
      BLANK,
      ...text(
        `Each comes back at the same commit. For one of them: portmates restore ${clean(item.main)} --branch <name>`,
      ),
    ];
  }
  const { commit, isIn, branch, own, dir } = item;
  const where = isIn === null ? `on ${branch?.name ?? "no branch"}` : `in ${isIn}`;
  const installs = state.status?.projects.some(
    ({ checkout }) => checkout.dir === item.mainDir && checkout.installInWorktrees,
  );
  return [
    title,
    detail("Commit", `${commit.slice(0, 8)}, ${where}`),
    ...(own.length > 0 ? [detail("Kept", keptNames(own, room))] : []),
    detail("Was in", tilde(dir, screen.homeDir)),
    BLANK,
    ...text(
      `It comes back in the same folder, at the same commit${own.length > 0 ? ", with those files" : ""}. ` +
        (installs ? "Its packages are installed when it starts." : "Its packages aren’t kept."),
    ),
  ];
}

function keptNames(own: string[], room: number): string {
  const all = whatIsIn(own);
  return width(all) <= room ? all : someOf(own.map(clean), room);
}

const HOW = { new: "a new file", changed: "changed", deleted: "deleted" };

function needsLines(
  { unsaved, missing, programs, branch, main }: NeedsYou,
  detail: (label: string, value: string) => Line,
  room: number,
): Line[] {
  const lines: Line[] = [];
  const [first] = unsaved;
  if (first) {
    const files =
      unsaved.length === 1
        ? `${first.path}, ${HOW[first.how]}`
        : someOf(
            unsaved.map(({ path }) => clean(path)),
            room,
          );
    lines.push(detail("Unsaved", files));
  }
  const on = branch === null ? "on no branch" : `on ${branch}`;
  lines.push(
    detail(
      "Commits",
      missing === 0
        ? `All in ${main}`
        : `${missing} ${missing === 1 ? "isn’t" : "aren’t"} in ${main}, ${on}`,
    ),
  );
  if (programs.length > 0) {
    const names = programs.map(({ name, pid }) => `${clean(name)} (${pid})`);
    lines.push(detail("Running", someOf(names, room)));
  }
  return lines;
}

/** What the key for it would do. */
function hintFor({ unsaved, missing, programs, branch }: NeedsYou): string {
  if (missing > 0 && branch === null) {
    return "Its commits are on no branch, so they would be lost. Make one in its folder first: git switch -c <name>";
  }
  if (programs.length > 0) return "What started them has ended. x shows what they are, and asks.";
  const files = unsaved.length === 1 ? "the file is" : "the files are";
  const commits = "its branch stays, with those commits";
  if (unsaved.length === 0) return `With c, the folder goes and ${commits}.`;
  return `With c, ${files} kept for ${KEPT_DAYS} days and the folder goes${missing > 0 ? `, but ${commits}` : ""}.`;
}

function cleanUpKeys(state: State, columns: number): Line[] {
  const { keep, ask, open, stopAsking, bringBack } = cleanUpChoices(state);
  const rows = state.status ? cleanUpRows(state.status) : [];
  const row = selectedCleanUp(state);
  const keys: Span[][] = [];
  if (rows.length > 1) keys.push(key("↑↓", "choose"));
  if (keep && row?.kind === "needs") {
    const { length } = row.needs.unsaved;
    const what = length === 0 ? "the branch" : length === 1 ? "the file" : "the files";
    keys.push(key("c", `keep ${what}, clean up`));
  }
  const isMany = (item: KeptItem) => item.kind === "branches" && item.branches.length > 1;
  if (bringBack && row?.kind === "kept") {
    keys.push(key("r", isMany(row.item) ? "bring them all back" : "bring it back"));
  }
  if (ask?.kind === "stopAndClean") {
    keys.push(
      key("x", ask.needs.programs.length === 1 ? "stop it, clean up" : "stop them, clean up"),
    );
  }
  if (open) keys.push(key("o", row?.kind === "kept" ? "open the kept files" : "open the folder"));
  if (ask?.kind === "dropKept") {
    keys.push(key("x", isMany(ask.item) ? "delete them now" : "delete it now"));
  }
  if (stopAsking) keys.push(key("n", "stop asking about it"));
  keys.push(key("esc", "back"));
  return flow(keys, columns);
}
