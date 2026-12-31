/** How clean-up says things, in the terminal and on the dashboard. */
import { memory } from "../dashboard/text.ts";
import type { NeedsYou, Report } from "./records.ts";
import { counted } from "./worktrees.ts";

type Asked = Pick<NeedsYou, "unsaved" | "missing" | "programs" | "main">;

/** Why a worktree is still there: "1 unsaved file". */
export function whyNeeded({ unsaved, missing, programs, main }: Asked): string {
  if (unsaved.length > 0) {
    const what = unsaved.every(({ how }) => how === "new") ? "unsaved file" : "unsaved change";
    return counted(unsaved.length, what);
  }
  if (missing > 0)
    return `${counted(missing, "commit")} ${missing === 1 ? "isn’t" : "aren’t"} in ${main}`;
  return `${counted(programs.length, "program")} left running`;
}

/** "3 worktrees and 137 branches". "" when nothing went. */
export const whatWent = ({ worktrees, branches }: Pick<Report, "worktrees" | "branches">): string =>
  [
    ...(worktrees > 0 ? [counted(worktrees, "worktree")] : []),
    ...(branches > 0 ? [branches === 1 ? "1 branch" : `${branches} branches`] : []),
  ].join(" and ");

/** "Cleaned up 3 worktrees and 137 branches, and freed 383 MB" */
export function howItWent(report: Pick<Report, "worktrees" | "branches" | "freed">): string {
  const went = whatWent(report);
  if (went === "") return "Nothing had to be cleaned up";
  const freed = report.freed >= 1_000_000 ? `, and freed ${memory(report.freed)}` : "";
  return `Cleaned up ${went}${freed}`;
}

const isSameDay = (a: number, b: number): boolean =>
  new Date(a).toDateString() === new Date(b).toDateString();

const DAY_MS = 24 * 3600_000;

/** "January 7" */
export const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric" });

/** "today at 9:00" */
export function momentOf(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  let day = dayOf(at);
  if (isSameDay(at, now)) day = "today";
  else if (isSameDay(at, now - DAY_MS)) day = "yesterday";
  return `${day} at ${time}`;
}

/** "this morning", "today" or "yesterday". Null for longer ago. */
export function partOfDay(at: number, now = Date.now()): string | null {
  if (isSameDay(at, now)) return new Date(at).getHours() < 12 ? "this morning" : "today";
  return isSameDay(at, now - DAY_MS) ? "yesterday" : null;
}
