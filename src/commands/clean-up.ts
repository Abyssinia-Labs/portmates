/** Cleaning up finished worktrees and merged branches: by itself, by hand, and undoing it. */
import { realpath } from "node:fs/promises";
import { isDue, noteDay } from "../clean-up/daily.ts";
import {
  cleanUp,
  type Host,
  refresh,
  restoreBranches,
  restoreWorktree,
  tidy,
} from "../clean-up/index.ts";
import {
  KEPT_DAYS,
  type KeptBranches,
  type KeptItem,
  type KeptWorktree,
  keptUntil,
  readKept,
} from "../clean-up/kept.ts";
import { readReports, writeMark } from "../clean-up/records.ts";
import { dayOf, howItWent, momentOf, whyNeeded } from "../clean-up/words.ts";
import {
  counted,
  isOnFor,
  judge,
  listWorktrees,
  type Repository,
  repositoryOf,
} from "../clean-up/worktrees.ts";
import { findGit } from "../config.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import { type Context, errorText, joined, printable, UsageError } from "./context.ts";
import { forgetNow } from "./forget.ts";

export const hostOf = (context: Context): Host => ({
  registry: context.registry,
  isRunning: context.isRunning,
  isWindowOpen: context.isWindowOpen,
  forget: (name) => forgetNow(context, name),
});

/** The repositories that somebody chose this for. One whose folder is gone is left out. */
export async function chosenOnes({ registry }: Pick<Context, "registry">): Promise<Repository[]> {
  const { checkouts } = await registry.read();
  const found = new Map<string, Repository>();
  for (const { dir } of checkouts.filter((one) => one.cleanUp && one.mainDir === undefined)) {
    const repository = await repositoryOf(dir, checkouts).catch(() => null);
    if (repository) found.set(repository.top, repository);
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Has finished worktrees of this main checkout cleaned up once a day. Prints nothing. */
export async function turnOnCleanUp(context: Context, name: string): Promise<string[]> {
  // First, so that nothing is chosen when it can't be written.
  const problems = await context.dailyItem.install();
  await context.registry.setCleanUp(name, true);
  if (problems.length > 0) return problems;
  return (await context.dailyItem.check()) === "no" ? [NOT_FOUND] : [];
}

export const NOT_FOUND =
  "Nothing would be cleaned up: Portmates isn't found when macOS starts it, or no Node that is " +
  "new enough. Install it with the Node that a new terminal uses: npm install -g portmates";

export async function turnOffCleanUp(context: Context, checkout: Checkout): Promise<void> {
  const { checkouts } = await context.registry.read();
  const top = (await repositoryOf(checkout.dir, checkouts).catch(() => null))?.top;
  // Several projects can be in one repository, and it was chosen for all of that.
  for (const one of checkouts.filter(({ cleanUp }) => cleanUp)) {
    const its = (await repositoryOf(one.dir, checkouts).catch(() => null))?.top;
    if (one.name === checkout.name || (top !== undefined && its === top)) {
      await context.registry.setCleanUp(one.name, false);
    }
  }
  await dropUnusedDaily(context);
}

/** Removes the daily item once nobody chose it and nothing waits to be deleted for good. */
export async function dropUnusedDaily(context: Context): Promise<void> {
  const { checkouts } = await context.registry.read();
  if (checkouts.some(({ cleanUp }) => cleanUp)) return;
  if ((await readKept()).length === 0) await context.dailyItem.remove();
}

/** `portmates clean-up`: how things are. `run`: does it now, where it was chosen. */
export async function cleanUpNow(
  context: Context,
  action: string | undefined,
  daily: boolean,
): Promise<number> {
  if (action === undefined && !daily) return showCleanUp(context);
  if (action !== "run") {
    throw new UsageError("It is `portmates clean-up`, or `portmates clean-up run`.");
  }
  if (daily && !(await isDue())) return 0;
  const { out, err } = context;
  const chosen = await chosenOnes(context);
  let code = 0;
  for (const repository of chosen) {
    try {
      const report = await cleanUp(hostOf(context), repository, { fetches: true });
      out(`${repository.name}: ${howItWent(report)}.`);
      for (const needs of report.needs) out(`  ${needs.name} needs you: ${whyNeeded(needs)}`);
      for (const problem of report.problems) err(`  ${printable(problem)}`);
      if (report.problems.length > 0) code = 1;
    } catch (error) {
      err(`${repository.name}: ${printable(errorText(error))}`);
      code = 1;
    }
  }
  if (chosen.length === 0) out(NOT_CHOSEN);
  await tidy();
  if (daily) await noteDay();
  await dropUnusedDaily(context);
  return code;
}

const NOT_CHOSEN =
  "No project is cleaned up by itself. Choose it for one with `portmates setup <name> --clean-up on`.";

async function showCleanUp(context: Context): Promise<number> {
  const { out } = context;
  await tidy();
  const [chosen, reports, kept] = await Promise.all([
    chosenOnes(context),
    readReports(),
    readKept(),
  ]);
  if (chosen.length === 0) out(NOT_CHOSEN);
  for (const { top, name } of chosen) {
    const report = reports.get(top);
    out(
      report
        ? `${name} is cleaned up once a day. Last time ${momentOf(report.at)}: ${lower(howItWent(report))}.`
        : `${name} is cleaned up once a day. It hasn't run yet.`,
    );
    for (const problem of report?.problems ?? []) out(`  ${printable(problem)}`);
  }
  const needs = chosen.flatMap(({ top }) => reports.get(top)?.needs ?? []);
  if (needs.length > 0) {
    out(`\n${needs.length === 1 ? "This one needs" : "These need"} you. Press v on the dashboard:`);
    out(table(needs.map((one) => [one.name, whyNeeded(one), printable(one.dir)])));
  }
  if (kept.length > 0) {
    out("\nYou can bring these back:");
    out(
      table(kept.map((item) => [nameOf(item), `until ${dayOf(keptUntil(item))}`, howBack(item)])),
    );
  }
  return 0;
}

const lower = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

const nameOf = (item: KeptItem): string =>
  item.kind === "worktree"
    ? item.name
    : `${counted(item.branches.length, "branch").replace(/hs$/, "hes")} of ${item.main}`;

const howBack = (item: KeptItem): string =>
  item.kind === "worktree"
    ? `portmates restore ${item.name}`
    : `portmates restore ${item.main} --branch <name>`;

function table(rows: string[][]): string {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0)));
  return rows
    .map((row) => `  ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ")}`.trimEnd())
    .join("\n");
}

// done

/** How many files or programs are named. The rest is a number. */
const NAMED = 5;

/** `portmates done`: an agent's or a person's last step in a worktree, after the merge. */
export async function done(context: Context): Promise<number> {
  const { out, err, registry } = context;
  const git = await findGit(await realpath(context.cwd));
  if (git?.mainDir === undefined) {
    throw new PortmatesError(
      "Run `portmates done` in a git worktree whose work is merged. This folder isn't in one" +
        `${git ? ": it is a main checkout, which always stays" : ""}.`,
    );
  }
  let { checkouts } = await registry.read();
  const repository = await repositoryOf(git.top, checkouts);
  if (!repository) throw new PortmatesError("Git can't tell which project this worktree is of.");
  const { name: main, top } = repository;
  if (!isOnFor(top, checkouts)) {
    const isKnown = checkouts.some(({ dir }) => dir === top);
    out(
      `Clean-up is off for ${main}, so nothing was deleted. A person can turn it on:\n` +
        `${isKnown ? "" : `cd ${printable(top)} && `}portmates setup ${isKnown ? `${main} ` : ""}--clean-up on`,
    );
    return 0;
  }
  const running = checkouts.filter(
    (one) => (one.dir === git.top || one.dir.startsWith(`${git.top}/`)) && context.isRunning(one),
  );
  for (const checkout of running) {
    await context.stopProject(checkout, "one");
    out(`Stopped ${checkout.name}’s dev server.`);
  }
  const problem = await refresh(repository);
  if (problem !== null)
    err(`This goes by what was fetched last, because fetching failed: ${problem}`);

  ({ checkouts } = await registry.read());
  const worktree = (await listWorktrees(repository, checkouts)).find(({ dir }) => dir === git.top);
  if (!worktree) throw new PortmatesError("Git doesn't know this folder as a worktree any more.");
  const { name } = worktree;
  const { verdict } = await judge(worktree, {
    isRunning: context.isRunning,
    isDone: true,
    isAsked: true,
    isLeaving: await ancestors(context),
  });
  if (verdict.kind === "stays") {
    out(`${name} can’t go: ${printable(verdict.why)}.`);
    return 1;
  }
  if (verdict.kind === "goes") {
    await writeMark({ dir: worktree.dir, done: { commit: verdict.commit, at: Date.now() } });
    const own = [...verdict.ignored, ...verdict.own].map(printable);
    const files =
      own.length === 0
        ? ""
        : `Its ${some(own)} ${own.length === 1 ? "is" : "are"} kept for ${KEPT_DAYS} days. `;
    out(
      `${name} is done: its work is in ${verdict.isIn}, and nothing in it is unsaved.\n` +
        "  Its folder and branch go at the next clean-up, once no program works in it.\n" +
        `  ${files}To bring it all back: portmates restore ${name}`,
    );
    return 0;
  }

  const { unsaved, missing, programs } = verdict;
  out(`${name} can’t go yet:`);
  const say = (label: string, lines: string[]) => {
    for (const [i, line] of lines.entries()) out(`  ${(i === 0 ? label : "").padEnd(10)}${line}`);
  };
  const HOW = {
    new: "isn’t in git",
    changed: "has changes that aren’t committed",
    deleted: "was deleted, and that isn’t committed",
  };
  const few = <T>(all: T[], line: (one: T) => string) => [
    ...all.slice(0, NAMED).map(line),
    ...(all.length > NAMED ? [`and ${all.length - NAMED} more`] : []),
  ];
  say(
    "Unsaved",
    few(unsaved, ({ path, how }) => `${printable(path)} ${HOW[how]}`),
  );
  if (missing > 0) {
    say("Commits", [`${missing} ${missing === 1 ? "isn’t" : "aren’t"} in ${verdict.main} yet`]);
  }
  say(
    "Running",
    few(programs, (one) => `${one.name}, process ${one.pid}, was started here and left running`),
  );
  const todo = [
    ...(unsaved.length > 0
      ? [`commit or delete ${unsaved.length === 1 ? "the file" : "the files"}`]
      : []),
    ...(missing > 0 ? ["merge its work"] : []),
    ...(programs.length > 0
      ? [
          programs.length === 1
            ? "stop that program if it is yours"
            : "stop those programs if they are yours",
        ]
      : []),
  ];
  const all = joined(todo);
  out(
    `\n${missing === 0 ? `Its commits are all in ${verdict.main}. ` : ""}` +
      `${all.charAt(0).toUpperCase()}${all.slice(1)}. Then run portmates done again.`,
  );
  return 1;
}

const some = (names: string[]): string =>
  names.length <= NAMED
    ? joined(names)
    : `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`;

/** This process and what it was started from, such as the agent that runs it. */
async function ancestors({ parents }: Context): Promise<Set<number>> {
  const all = await parents();
  const found = new Set<number>();
  for (
    let pid: number | undefined = process.pid;
    pid !== undefined && pid > 1;
    pid = all.get(pid)
  ) {
    if (found.has(pid)) break;
    found.add(pid);
  }
  return found;
}

// restore

export async function restore(
  context: Context,
  name: string | undefined,
  branch: string | undefined,
): Promise<number> {
  await tidy();
  const kept = await readKept();
  if (name === undefined) {
    if (branch !== undefined) {
      throw new UsageError("Of which project? portmates restore <project> --branch <name>");
    }
    if (kept.length === 0) context.out("Nothing was cleaned up in the last 7 days.");
    else {
      const rows = kept.map((item) => [
        nameOf(item),
        `until ${dayOf(keptUntil(item))}`,
        howBack(item),
      ]);
      context.out(table(rows));
    }
    return 0;
  }
  if (branch !== undefined) return restoreBranch(context, kept, name, branch);
  const found = kept.find(
    (item): item is KeptWorktree => item.kind === "worktree" && item.name === name.toLowerCase(),
  );
  if (!found) {
    const there = kept.flatMap((item) => (item.kind === "worktree" ? [item.name] : []));
    throw new PortmatesError(
      `Nothing called "${printable(name)}" was cleaned up in the last ${KEPT_DAYS} days.` +
        `${there.length > 0 ? ` There is ${some(there)}.` : ""}`,
    );
  }
  for (const line of await bringBack(context, found)) context.out(line);
  return 0;
}

/** What to say about it, after it is back. */
export async function bringBack(context: Context, item: KeptWorktree): Promise<string[]> {
  const said = await restoreWorktree(hostOf(context), item);
  const { checkouts } = await context.registry.read();
  const installs = checkouts.some(
    ({ dir, installInWorktrees }) => dir === item.mainDir && installInWorktrees,
  );
  const files = item.own.length > 0 ? `, with its ${some(item.own.map(printable))}` : "";
  await dropUnusedDaily(context);
  return [
    `${item.name} is back in ${printable(item.dir)}, at ${item.commit.slice(0, 8)}${files}.`,
    ...said,
    installs
      ? "Its packages are installed when it starts."
      : "Install its packages before you start it.",
  ];
}

async function restoreBranch(
  context: Context,
  kept: KeptItem[],
  project: string,
  branch: string,
): Promise<number> {
  const found = kept.find(
    (item): item is KeptBranches =>
      item.kind === "branches" &&
      item.main === project.toLowerCase() &&
      item.branches.some(({ name }) => name === branch),
  );
  if (!found) {
    throw new PortmatesError(
      `No branch "${printable(branch)}" of ${printable(project)} was cleaned up in the last ` +
        `${KEPT_DAYS} days.`,
    );
  }
  const taken = await restoreBranches(found, branch);
  if (taken.length > 0) {
    throw new PortmatesError(`There is a branch called ${printable(branch)} already, which stays.`);
  }
  const commit = found.branches.find(({ name }) => name === branch)?.commit.slice(0, 8);
  context.out(`${printable(branch)} is back, at ${commit}.`);
  return 0;
}
