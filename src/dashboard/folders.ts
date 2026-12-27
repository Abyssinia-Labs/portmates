/** The part of the question that `c` asks which is about deleting folders. */
import { basename, dirname } from "node:path";
import { joined } from "../commands/context.ts";
import type { Checkout } from "../types.ts";
import { type Deletable, type Look, type Stays, stays } from "../worktree-folder.ts";
import { mainName } from "./setup.ts";
import type { ClearAction, State } from "./state.ts";
import { clean, memory, width, wrap } from "./text.ts";
import type { Line, Screen, Span, Style } from "./view.ts";

type Size = Pick<Screen, "columns" | "rows">;

interface Going {
  checkout: Checkout;
  look: Deletable;
}

/** Those of the finished ones whose folder can go. None while that isn't known. */
export const goingOf = ({ finished, looks }: ClearAction): Going[] =>
  finished.flatMap((checkout, i) => {
    const look = looks?.[i];
    return look && !stays(look) ? [{ checkout, look }] : [];
  });

const stayingOf = ({ finished, looks }: ClearAction): { checkout: Checkout; look: Stays }[] =>
  finished.flatMap((checkout, i) => {
    const look = looks?.[i];
    return look && stays(look) ? [{ checkout, look }] : [];
  });

/** The question with what is known about the folders, if it is still the one that was asked. */
export function withLooks(state: State, finished: Checkout[], looks: Look[]): State {
  const { question } = state;
  if (question?.kind !== "clear" || question.finished !== finished) return state;
  return { ...state, question: { ...question, looks } };
}

/** The finished ones of a question whose folders nobody looked at yet. */
export const toLookAt = ({ question }: State): Checkout[] | null =>
  question?.kind === "clear" && question.finished.length > 0 && !question.looks
    ? question.finished
    : null;

const plain = (text: string): Span => ({ text });
const bold = (text: string): Span => ({ text, bold: true });
const faint = (text: string): Span => ({ text, faint: true });
const BLANK: Line = { spans: [] };

const totalOf = (going: Going[]): string =>
  memory(going.reduce((sum, { look }) => sum + look.size, 0));

const foldersOf = (count: number): string => (count === 1 ? "1 folder" : `${count} folders`);

/** "With d, 4 of their folders go too. That frees 5.4 GB." */
export function offerLines(question: ClearAction, { columns }: Screen): Line[] {
  const going = goingOf(question);
  if (going.length === 0) return [];
  const { finished, checkouts } = question;
  const hasOthers = checkouts.length > finished.length;
  let which = `${going.length} of their folders go`;
  if (going.length === 1) which = "1 of their folders goes";
  if (going.length === finished.length) which = "their folders go";
  if (finished.length === 1) which = "its folder goes";
  // Those that are gone have none.
  if (hasOthers)
    which = `${foldersOf(going.length)} of finished ones ${going.length === 1 ? "goes" : "go"}`;
  const freed = totalOf(going);
  const words = `With d, ${which} too. That frees ${freed}.`;
  const lines = wrap(words, columns - 2);
  const [first = ""] = lines;
  if (lines.length > 1) return lines.map((each) => ({ spans: [plain(`  ${each}`)] }));
  const [between = ""] = first.slice("With d".length).split(freed);
  return [{ spans: [plain("  With "), bold("d"), plain(between), bold(freed), plain(".")] }];
}

/** What d does, for the line with the keys. */
export function offerWords(question: ClearAction): string {
  const { length } = goingOf(question);
  if (question.checkouts.length === 1) return "forget it and delete its folder";
  return `forget them and delete ${foldersOf(length)}`;
}

/** What y does in the second question. */
export function sureWords(question: ClearAction): string {
  const { length } = question.checkouts;
  if (length === 1) return "forget it, delete its folder";
  return `forget ${length}, delete ${foldersOf(goingOf(question).length)}`;
}

/** The lines that aren't the question, at the least: the title, a rule and two lines of keys. */
const AROUND = 4;
/** Between two columns. */
const GAP = 3;
/** Where the columns begin in the design, which is where they are in the list too. */
const COLUMNS = { size: 42, what: 52 };

/**
 * Names every folder that would be deleted, and what goes with it. Null when there is no room for
 * all of them: nobody should say yes to what they can't see.
 */
function namingLines(question: ClearAction, state: State, screen: Size): Line[] | null {
  const room = screen.columns - 2;
  const going = goingOf(question);
  const one = going.length === 1;
  const nameOf = nameIn(question, state);
  const title = textLines(
    one
      ? "Delete the folder of 1 worktree? This can’t be undone."
      : `Delete the folders of ${going.length} worktrees? This can’t be undone.`,
    room,
    RED,
  );
  const branches = one
    ? "Its branch stays, and everything on it."
    : "Their branches stay, and everything on them.";
  const hasNamed = going.some(({ look }) => look.ignored.length > 0);
  const what = (where: string) =>
    textLines(
      hasNamed
        ? `${where} is what git doesn’t keep, such as local test data. It goes for good, with ` +
            `the packages. ${branches}`
        : `What is in ${one ? "it" : "them"} goes for good. ${branches}`,
      room,
    );
  const staying = stayingOf(question);
  const table = [
    ...title,
    BLANK,
    ...tableLines(going, nameOf, room),
    BLANK,
    ...what("On the right"),
    ...(staying.length === 0 ? [] : [BLANK, ...stayingLines(staying, nameOf, room)]),
  ];
  const names = going.map(({ checkout, look }) => {
    const inside = whatIsIn(look.ignored);
    return `${nameOf(checkout)}${inside === "" ? "" : ` (${inside})`}`;
  });
  const kept = joined(staying.map(({ checkout }) => nameOf(checkout)));
  // Without the columns, since each name matters more than how large its folder is.
  const short = [
    ...title,
    ...textLines(joined(names), room),
    ...textLines(`That frees ${totalOf(going)}.`, room),
    ...what("Behind each name"),
    ...(staying.length === 0 ? [] : textLines(`Only forgotten: ${kept}`, room)),
  ];
  return [table, short].find((lines) => lines.length <= screen.rows - AROUND) ?? null;
}

export const sureLines = (question: ClearAction, state: State, screen: Size): Line[] =>
  namingLines(question, state, screen) ?? [
    ...textLines(
      `There is no room here to name the ${counted(goingOf(question).length, "folder")}.`,
      screen.columns - 2,
      RED,
    ),
    ...textLines(
      "Make the window larger, or run: portmates forget --finished --delete-folders",
      screen.columns - 2,
    ),
  ];

/** Whether y counts in the second question, and is shown there. */
export const canSayYes = (question: ClearAction, state: State, screen: Size): boolean =>
  namingLines(question, state, screen) !== null;

const RED: Style = { bold: true, color: "red" };

const textLines = (words: string, room: number, style: Style = {}): Line[] =>
  wrap(words, room).map((each) => ({ spans: [{ text: `  ${each}`, ...style }] }));

const counted = (count: number, what: string): string =>
  count === 1 ? `one ${what}` : `${count} ${what}s`;

/** Short below one project. When they are of several, only the whole name says which. */
function nameIn({ finished }: ClearAction, state: State): (checkout: Checkout) => string {
  const mains = new Set(finished.map((checkout) => mainName(checkout, state.status)));
  return (checkout) => {
    const main = mainName(checkout, state.status);
    const { name } = checkout;
    const isShort = mains.size === 1 && name.startsWith(`${main}-`);
    return clean(isShort ? name.slice(main.length + 1) : name);
  };
}

function tableLines(going: Going[], nameOf: (checkout: Checkout) => string, room: number): Line[] {
  const names = going.map(({ checkout }) => nameOf(checkout));
  const longest = 2 + Math.max(...names.map(width));
  // Where they are in the design, unless that leaves too little for what is behind them.
  const isWide = room >= 90 && longest + 2 <= COLUMNS.size;
  const size = isWide ? COLUMNS.size : longest + GAP;
  const at = isWide ? COLUMNS.what : size + "999 MB".length + GAP;
  const rest = room + 2 - at;
  return going.flatMap(({ look }, i) => {
    const name = `  ${names[i]}`;
    const space = memory(look.size);
    const inside = whatIsIn(look.ignored);
    const start = [
      plain(name + " ".repeat(Math.max(1, size - width(name)))),
      plain(space.padEnd(Math.max(0, at - size))),
    ];
    if (inside === "") return [{ spans: start }];
    // Below it, where there is no room beside it.
    if (rest < 20) {
      const below = wrap(inside, room - 2).map((each) => ({ spans: [faint(`    ${each}`)] }));
      return [{ spans: start }, ...below];
    }
    const [first = "", ...others] = wrap(inside, rest);
    return [
      { spans: [...start, faint(first)] },
      ...others.map((each) => ({ spans: [plain(" ".repeat(at)), faint(each)] })),
    ];
  });
}

/** ".convex and .wrangler in packages/web, and data at the top" */
export function whatIsIn(ignored: string[]): string {
  const byPlace = new Map<string, string[]>();
  for (const path of ignored) {
    const place = dirname(path);
    byPlace.set(place, [...(byPlace.get(place) ?? []), clean(basename(path))]);
  }
  const top = byPlace.get(".");
  byPlace.delete(".");
  const parts = [...byPlace].map(([place, names]) => `${joined(names)} in ${clean(place)}`);
  if (!top) return parts.join(", ");
  return parts.length === 0 ? joined(top) : `${parts.join(", ")}, and ${joined(top)} at the top`;
}

/** "▲ gift-cards keeps its folder. Its .env.local isn’t the main checkout’s." */
function stayingLines(
  staying: { checkout: Checkout; look: Stays }[],
  nameOf: (checkout: Checkout) => string,
  room: number,
): Line[] {
  const lines = staying.flatMap(({ checkout, look }) => {
    const says = `▲ ${nameOf(checkout)} keeps its folder.`;
    const why = clean(`${look.why.charAt(0).toUpperCase()}${look.why.slice(1)}.`);
    return wrap(`${says} ${why}`, room).map((each, i): Line => {
      if (i > 0 || !each.startsWith(says)) return { spans: [plain(`  ${each}`)] };
      const spans: Span[] = [
        { text: `  ${says}`, color: "yellow" },
        plain(each.slice(says.length)),
      ];
      return { spans };
    });
  });
  const [first] = staying;
  let then = "They are only forgotten. Delete their folders yourself if you don’t need them.";
  if (staying.length === 1) {
    then = "It is only forgotten. Delete the folder yourself if you don’t need it.";
    if (first?.look.about === "file") {
      then = "It is only forgotten. Delete the folder yourself if you don’t need that file.";
    }
  }
  return [...lines, ...wrap(then, room).map((each) => ({ spans: [faint(`  ${each}`)] }))];
}
