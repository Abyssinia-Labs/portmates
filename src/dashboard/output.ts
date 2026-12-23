import type { Checkout } from "../types.ts";
import { charWidth, clean } from "./text.ts";

/**
 * What a project printed, as plain lines. It can hold anything: nothing in it
 * may reach the terminal as more than text, or take long to look at.
 */

/** More than anyone scrolls through. What comes before is left out. */
const MOST_CHARS = 256 * 1024;
const MOST_LINES = 5000;
/** A text this long is the last part of a longer one, so its first line is half a line. */
const SURELY_CUT = 16 * 1024;
const TAB = 8;

// Titles, links and other reports; then colours, cursor movements and the like; then short ones.
// Each also matches when it breaks off, and none can match in more than one way.
const REPORT =
  "(?:\\x1b[\\]PX^_]|[\\x90\\x98\\x9d-\\x9f])[^\\x07\\x1b\\x9c\\n]*(?:\\x07|\\x1b\\\\|\\x9c)?";
const CONTROL = "(?:\\x1b\\[|\\x9b)([0-?]*)[ -/]*([@-~]?)";
const SHORT = "\\x1b[ -/]*[0-~]?";
const PIECES = new RegExp(`${REPORT}|${CONTROL}|${SHORT}|[\\s\\S]`, "gu");
const SPECIAL = /\p{Cc}/u;

/** One line as a terminal shows it in the end: what was written over is gone. */
function settle(line: string): string {
  const cells: string[] = [];
  let at = 0;
  for (const [piece, parameters = "", command] of line.matchAll(PIECES)) {
    if (command === "K") {
      // Clears the rest of the line, its start, or all of it.
      if (/^0*$/.test(parameters)) cells.length = Math.min(cells.length, at);
      else if (parameters === "1") cells.fill(" ", 0, at + 1);
      else if (parameters === "2") cells.fill(" ");
    } else if (command === "G") {
      at = Math.min(cells.length, Math.max(0, Number(parameters || 1) - 1 || 0));
    } else if (piece === "\r") at = 0;
    else if (piece === "\b") at = Math.max(0, at - 1);
    else if (piece === "\t") {
      do {
        cells[at] ??= " ";
        at += 1;
      } while (at % TAB !== 0);
    } else if (piece.length > 2 || SPECIAL.test(piece)) {
      // A sequence, or a control character on its own.
    } else if (at > 0 && charWidth(piece) === 0) cells[at - 1] += piece;
    else {
      cells[at] = piece;
      at += 1;
    }
  }
  return cells.join("").trimEnd();
}

/** The lines to show. `text` may begin in the middle of anything. */
export function readable(text: string): string[] {
  let part = text.length > MOST_CHARS ? text.slice(-MOST_CHARS) : text;
  if (text.length > SURELY_CUT || part.startsWith("\ufffd")) {
    const end = part.indexOf("\n");
    if (end >= 0) part = part.slice(end + 1);
  }
  const lines = part.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-MOST_LINES).map((line) => clean(SPECIAL.test(line) ? settle(line) : line));
}

/** A message that may have such text in it, like the last lines of a failed start. */
export const plain = (text: string): string => readable(text).join("\n").trim();

/** The output that is open. */
export interface Output {
  /** As it was when the output was opened. */
  checkout: Checkout;
  /** As it was read last. Null until the first read is done. */
  text: string | null;
  lines: string[];
  /** Why the last read failed. */
  problem: string | null;
  /** The first row on the screen: which line, and which part of it when it wraps. Null: the end. */
  top: { line: number; part: number } | null;
}

export const openOutput = (checkout: Checkout): Output => ({
  checkout,
  text: null,
  lines: [],
  problem: null,
  top: null,
});

/** The output after a read. Someone who scrolled up keeps looking at the same lines. */
export function withText(before: Output, text: string): Output {
  if (text === before.text) return before.problem === null ? before : { ...before, problem: null };
  const lines = readable(text);
  const top = before.top && { ...before.top, line: find(before.lines, before.top.line, lines) };
  return { ...before, text, lines, problem: null, top };
}

/** Where a line went, now that the oldest ones may be gone. The first line when it is gone too. */
function find(old: string[], at: number, lines: string[]): number {
  // The last line may have been half a line.
  const known = old.slice(at, Math.min(at + 8, old.length - 1));
  for (let i = Math.min(at, lines.length - 1); i >= 0; i -= 1) {
    if (known.every((line, n) => lines[i + n] === line)) return i;
  }
  return 0;
}

/** The lines cut to the width of the screen. */
interface Rows {
  rows: string[];
  /** The row at which each line begins. */
  starts: number[];
}

const kept = new WeakMap<string[], { columns: number; layout: Rows }>();

/** Remembers the last answer, since only the scrolling changes most of the time. */
function layOut(lines: string[], columns: number): Rows {
  const known = kept.get(lines);
  if (known?.columns === columns) return known.layout;
  const layout: Rows = { rows: [], starts: [] };
  for (const line of lines) {
    layout.starts.push(layout.rows.length);
    let from = 0;
    let at = 0;
    let used = 0;
    for (const char of line) {
      const more = charWidth(char);
      if (used + more > columns) {
        layout.rows.push(line.slice(from, at));
        [from, used] = [at, 0];
      }
      used += more;
      at += char.length;
    }
    layout.rows.push(line.slice(from));
  }
  kept.set(lines, { columns, layout });
  return layout;
}

/** The size of the part of the screen that shows it. */
export interface Page {
  columns: number;
  rows: number;
}

function topRow({ lines, top }: Output, page: Page): number {
  const { rows, starts } = layOut(lines, page.columns);
  const last = Math.max(0, rows.length - page.rows);
  if (!top) return last;
  const begin = starts[top.line] ?? 0;
  const next = starts[top.line + 1] ?? rows.length;
  // After a resize the line may have fewer parts than before.
  return Math.min(last, begin + Math.max(0, Math.min(top.part, next - begin - 1)));
}

export function visible(output: Output, page: Page): string[] {
  const from = topRow(output, page);
  return layOut(output.lines, page.columns).rows.slice(from, from + page.rows);
}

/** Moves by this many rows. At the end it follows what comes. */
export function scroll(output: Output, by: number, page: Page): Output {
  const { rows, starts } = layOut(output.lines, page.columns);
  const at = Math.max(0, topRow(output, page) + by);
  if (at >= rows.length - page.rows) return output.top === null ? output : { ...output, top: null };
  const line = starts.findLastIndex((begin) => begin <= at);
  const part = at - (starts[line] ?? 0);
  if (output.top?.line === line && output.top.part === part) return output;
  return { ...output, top: { line, part } };
}
