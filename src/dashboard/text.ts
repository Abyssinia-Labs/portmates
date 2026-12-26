import { joined, printable } from "../commands/context.ts";

/**
 * Text from outside, made safe to draw: control characters and characters that
 * reorder a line become "?". Invisible joiners and variation selectors go,
 * because terminals disagree on how wide they make a character. So do accents
 * piled on one character, which would make a line long without making it wide.
 */
export const clean = (text: string): string =>
  printable(text.normalize("NFC"))
    .replace(/\u200b|\u200c|\u200d|\u2060|\ufeff|[\ufe00-\ufe0f]/gu, "")
    .replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "?")
    .replace(/([\p{Mn}\p{Me}\u1160-\u11ff]{4})[\p{Mn}\p{Me}\u1160-\u11ff]+/gu, "$1");

const NO_WIDTH = /^[\p{Mn}\p{Me}\u1160-\u11ff]$/u;
const WIDE =
  /^(?:[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1aff0}-\u{1b2ff}\u{1d300}-\u{1d37f}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation})$/u;

/** How many columns one character takes. When terminals differ, the larger number. */
export const charWidth = (char: string): number => {
  if (char < "\u0300") return 1;
  if (NO_WIDTH.test(char)) return 0;
  return WIDE.test(char) ? 2 : 1;
};

export const width = (text: string): number => {
  let total = 0;
  for (const char of text) total += charWidth(char);
  return total;
};

/** As much of the start as fits. */
export function start(text: string, room: number): string {
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += charWidth(char);
    if (used > room) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** As much of the end as fits, never beginning with a loose accent. */
export function end(text: string, room: number): string {
  const chars = [...text];
  let used = 0;
  let from = chars.length;
  while (from > 0 && used + charWidth(chars[from - 1] as string) <= room) {
    from -= 1;
    used += charWidth(chars[from] as string);
  }
  while (from < chars.length && from > 0 && charWidth(chars[from] as string) === 0) from += 1;
  return chars.slice(from).join("");
}

/** The parts that stay of a text that is too long: its start and its end. */
export function ends(text: string, room: number): [string, string] | null {
  if (width(text) <= room) return null;
  const first = start(text, Math.ceil((room - 1) / 2));
  return [first, end(text, room - 1 - width(first))];
}

/** Keeps the end of a path that is too long, since worktrees differ there. */
export const shortPath = (path: string, room: number): string =>
  width(path) <= room ? path : `…${end(path, room - 1)}`;

/** Breaks a text into lines at its spaces, and a word that is too long anywhere. */
export function wrap(text: string, room: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (let word of paragraph.split(" ")) {
      if (line !== "" && width(line) + 1 + width(word) <= room) {
        line += ` ${word}`;
        continue;
      }
      if (line !== "") lines.push(line);
      while (width(word) > room) {
        const piece = start(word, room) || word;
        lines.push(piece);
        word = word.slice(piece.length);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

/** The words as `all` has them or, when that is too long, "a, b and 3 more": at least one. */
export function someOf(words: string[], room: number, all = joined(words)): string {
  if (width(all) <= room) return all;
  for (let count = words.length - 1; count > 0; count -= 1) {
    const some = `${words.slice(0, count).join(", ")} and ${words.length - count} more`;
    if (width(some) <= room || count === 1) return some;
  }
  return all;
}

/** Quoted if a shell would read anything in it as more than text. A leading ~ keeps working. */
export function shellPath(path: string): string {
  if (/^[\w@%+=:,./~-]+$/.test(path)) return path;
  const [home, rest] = path.startsWith("~/") ? ["~/", path.slice(2)] : ["", path];
  return `${home}${quoted(rest)}`;
}

/** A command as it would be typed. */
export const typed = (command: string[]): string =>
  command
    // "{3000}" is how a port is written, and a shell leaves it alone.
    .map((word) => (/^(?![~=])(?:[\w@%+=:,./~-]|\{\d+\})+$/.test(word) ? word : quoted(word)))
    .join(" ");

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** "6s", "38m", "2h 04m", "3d 04h" */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const two = (value: number) => String(value).padStart(2, "0");
  if (minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m`;
  if (hours < 24) return `${hours}h ${two(minutes % 60)}m`;
  return `${Math.floor(hours / 24)}d ${two(hours % 24)}h`;
}

/** "96 MB", "1.2 GB", "12 GB", as Activity Monitor counts them. */
export function memory(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  if (mb < 999.5) return `${Math.round(mb)} MB`;
  const gb = Math.max(1, mb / 1024);
  return `${gb < 9.95 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

const count = (value: number, unit: string): string => `${value} ${unit}${value === 1 ? "" : "s"}`;

/** "3 hours": as many as have passed whole, or minutes in the first hour. */
export function lasting(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? count(minutes, "minute") : count(Math.floor(minutes / 60), "hour");
}

/** What is left of a time: "50 minutes", "1 hour", "1h 40m". Rather a little too long. */
export function left(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return count(minutes, "minute");
  return minutes % 60 === 0 ? count(minutes / 60, "hour") : duration(minutes * 60_000);
}

/** "38 minutes ago", "2 hours 14 minutes ago", and from a day on "yesterday" or "3 days ago" */
export function ago(then: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (minutes === 0) return `${count(seconds, "second")} ago`;
  if (hours === 0) return `${count(minutes, "minute")} ago`;
  if (hours < 24) {
    const rest = minutes % 60;
    return `${count(hours, "hour")}${rest === 0 ? "" : ` ${count(rest, "minute")}`} ago`;
  }
  // Days as people count them, so by the date. Rounded, because some have 23 or 25 hours.
  const date = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.max(1, Math.round((date(now) - date(then)) / 86_400_000));
  return days === 1 ? "yesterday" : `${days} days ago`;
}
