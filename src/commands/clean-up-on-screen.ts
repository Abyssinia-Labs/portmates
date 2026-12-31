/** What the dashboard reads and does about clean-up. */
import {
  type CleanOptions,
  cleanUp,
  decide,
  dropKept,
  preview,
  restoreBranches,
  showFolder,
  tidy,
} from "../clean-up/index.ts";
import { KEPT_DAYS, keptUntil, readKept } from "../clean-up/kept.ts";
import { readMarks, readReports, writeMark } from "../clean-up/records.ts";
import { howItWent, whatWent, whyNeeded } from "../clean-up/words.ts";
import { isOnFor, type Repository, repositoryOf } from "../clean-up/worktrees.ts";
import {
  type CleanUpAction,
  type CleanUpQuestion,
  type CleanUps,
  nameOfKept,
  type Preview,
} from "../dashboard/clean-up.ts";
import { memory } from "../dashboard/text.ts";
import { PortmatesError, type ProjectStatus } from "../types.ts";
import { bringBack, dropUnusedDaily, hostOf, turnOnCleanUp } from "./clean-up.ts";
import type { Context } from "./context.ts";

/** Null when there is nothing to say. What was kept long enough is deleted on the way. */
export async function readCleanUps(
  context: Context,
  projects: ProjectStatus[],
): Promise<CleanUps | null> {
  // The list of projects is worth more than this.
  const [reports, all] = await Promise.all([
    readReports().catch(() => new Map()),
    readKept().catch(() => []),
  ]);
  const now = Date.now();
  const kept = all.filter((item) => keptUntil(item) > now);
  if (kept.length < all.length) {
    tidy()
      .then(() => dropUnusedDaily(context))
      .catch(() => {});
  }
  if (reports.size === 0 && kept.length === 0) return null;
  const checkouts = projects.map(({ checkout }) => checkout);
  return {
    // Where it is off, nobody is asked for anything.
    reports: [...reports.values()].map((report) =>
      isOnFor(report.top, checkouts) ? report : { ...report, needs: [], problems: [] },
    ),
    kept,
  };
}

async function repositoryIn({ registry }: Context, dir: string): Promise<Repository> {
  const { checkouts } = await registry.read();
  const repository = await repositoryOf(dir, checkouts);
  if (!repository) throw new PortmatesError(`There is no git repository in ${dir}.`);
  return repository;
}

const TWO_DAYS_MS = 2 * 24 * 3600_000;

export async function previewCleanUp(
  context: Context,
  { dir, finished }: CleanUpQuestion,
  signal: AbortSignal,
): Promise<Preview> {
  const { judged, branches } = await preview(
    hostOf(context),
    await repositoryIn(context, dir),
    signal,
  );
  const isListed = new Set(finished.map((checkout) => checkout.name));
  const found: Preview = { worktrees: [], staying: [], branches, main: "main" };
  for (const { worktree, verdict, usedAt } of judged) {
    const { name } = worktree;
    if (verdict.kind === "goes") {
      const files = [...verdict.ignored, ...verdict.own];
      const isFresh = Date.now() - usedAt < TWO_DAYS_MS;
      found.worktrees.push({ dir: worktree.dir, name, size: verdict.size, files, isFresh });
      found.main = verdict.isIn;
    } else if (worktree.members.some((member) => isListed.has(member.name))) {
      const why = verdict.kind === "needs" ? whyNeeded(verdict) : verdict.why;
      found.staying.push({ name, why });
    }
  }
  return found;
}

/** Does it, and says how it went. */
export async function actOnCleanUp(context: Context, action: CleanUpAction): Promise<string[]> {
  switch (action.kind) {
    case "cleanUp":
      return cleanUpShown(context, action);
    case "keepAndClean":
    case "stopAndClean": {
      const { needs, top } = action;
      const repository = await repositoryIn(context, top);
      const { freed } = await decide(
        hostOf(context),
        repository,
        needs,
        action.kind === "keepAndClean"
          ? { kind: "keep" }
          : { kind: "stop", programs: needs.programs },
      );
      const space = freed >= 1_000_000 ? `, and freed ${memory(freed)}` : "";
      return [`Cleaned up ${needs.name}${space}. You can bring it back for ${KEPT_DAYS} days.`];
    }
    case "stopAsking": {
      const { dir, name } = action.needs;
      const mark = (await readMarks()).get(dir);
      await writeMark({ ...mark, dir, quiet: true });
      return [`${name} stays, and you aren’t asked about it again.`];
    }
    case "bringBack": {
      const { item } = action;
      if (item.kind === "worktree") return bringBack(context, item);
      const taken = await restoreBranches(item);
      await dropUnusedDaily(context);
      const back = item.branches.length - taken.length;
      const said = `${back === 1 ? "1 branch" : `${back} branches`} of ${item.main} ${back === 1 ? "is" : "are"} back.`;
      if (taken.length === 0) return [said];
      const some = taken.slice(0, 3).join(", ");
      throw new PortmatesError(
        `${said} There are others by now with these names, so they didn’t come back: ` +
          `${some}${taken.length > 3 ? ` and ${taken.length - 3} more` : ""}`,
      );
    }
    case "dropKept":
      await dropKept(action.item);
      await dropUnusedDaily(context);
      return [`Deleted ${nameOfKept(action.item)} for good.`];
    case "showFolder":
      await showFolder(action.dir);
      return [];
  }
}

async function cleanUpShown(
  context: Context,
  { dir, preview: shown, always }: CleanUpQuestion,
): Promise<string[]> {
  if (shown === undefined || typeof shown === "string") return [];
  const problems: string[] = [];
  if (always) {
    // It can be the worktrees that Portmates knows, and not their main checkout.
    const { name } = await context.registry.ensure(dir);
    problems.push(...(await turnOnCleanUp(context, name)));
  }
  const repository = await repositoryIn(context, dir);
  const only: NonNullable<CleanOptions["only"]> = {
    dirs: shown.worktrees.map((worktree) => worktree.dir),
    branches: shown.branches,
  };
  const report = await cleanUp(hostOf(context), repository, { only });
  const back = whatWent(report) === "" ? "" : " v shows what you can bring back.";
  const said = [
    `${howItWent(report)}.${back}`,
    ...(always ? [`From now on that happens once a day for ${repository.name}.`] : []),
  ];
  const left = shown.worktrees.length - report.worktrees - report.problems.length;
  if (left > 0)
    said.push(`${left} stayed, because something about ${left === 1 ? "it" : "them"} changed.`);
  if (report.problems.length + problems.length > 0) {
    throw new PortmatesError([...said, ...report.problems, ...problems].join("\n"));
  }
  return said;
}
