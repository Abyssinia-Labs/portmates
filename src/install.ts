/**
 * What Portmates knows about the packages of a worktree: whether they have to be installed
 * before it can start, and the words for that. src/installer.ts installs them.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { asTyped, lastLines } from "./commands/context.ts";
import { findPackagePlace, missingDependencies } from "./dependencies.ts";
import { isInstallingIn } from "./registry.ts";
import { findMain } from "./status.ts";
import { type Checkout, type Installed, type InstalledFolder, PortmatesError } from "./types.ts";

export interface NeededInstall {
  /** The folder with the lockfile. */
  dir: string;
  lockfile: string;
  command: string[];
  /**
   * "missing": there are none. "unfinished": Portmates began, and didn't get to the end.
   * "changed": the lockfile did, since Portmates installed them.
   */
  why: "missing" | "unfinished" | "changed";
  /** The registered main checkout, or null. */
  main: string | null;
  /** A person chose that the worktrees of that main checkout install when they start. */
  isChosen: boolean;
  /** The project that is installing them at this moment, if one is. */
  busy: string | null;
}

/**
 * What has to be installed before the project in `dir` can start. Null when nothing has to,
 * when nothing says how, and in a main checkout, where Portmates never installs. Packages that
 * a person installed are left alone, and so is a changed lockfile unless `isChosen`.
 */
export async function findInstall(
  { dir }: Pick<Checkout, "dir">,
  checkouts: Checkout[],
): Promise<NeededInstall | null> {
  const place = await findPackagePlace(dir);
  if (!place?.worktree) return null;
  const main = await findMain(dir, checkouts).catch(() => null);
  const isChosen = main?.installInWorktrees === true;
  const why = (await missingDependencies({ dir }))
    ? "missing"
    : await whyAgain(place, checkouts, isChosen);
  if (why === null) return null;
  return {
    dir: place.dir,
    lockfile: place.lockfile,
    command: place.install,
    why,
    main: main?.name ?? null,
    isChosen,
    busy: checkouts.find((checkout) => isInstallingIn(checkout, place.dir))?.name ?? null,
  };
}

async function whyAgain(
  { dir, lockfile }: { dir: string; lockfile: string },
  checkouts: Checkout[],
  isChosen: boolean,
): Promise<"unfinished" | "changed" | null> {
  const installed = checkouts.find((one) => one.installed?.dir === dir)?.installed;
  if (!installed) return null;
  const now = await lookAtFolder(dir);
  const { folder } = installed;
  if (installed.lockfile === undefined) {
    // Something changed it since: a person who put it right.
    const isSame = !folder || (folder.id === now.id && folder.changedAt === now.changedAt);
    return isSame ? "unfinished" : null;
  }
  // Not changedAt: tools keep their caches in there.
  if (!isChosen || folder?.id !== now.id) return null;
  return installed.lockfile === (await hashOf(dir, lockfile)) ? null : "changed";
}

/** The files in which package managers note what they installed. Bun has none. */
const NOTES = [
  "node_modules/.modules.yaml",
  "node_modules/.package-lock.json",
  "node_modules/.yarn-integrity",
  "node_modules/.yarn-state.yml",
  ".pnp.cjs",
];

export async function lookAtFolder(dir: string): Promise<InstalledFolder> {
  const look = (file: string) => stat(join(dir, file)).catch(() => null);
  const [folder, ...notes] = await Promise.all(["node_modules", ...NOTES].map(look));
  const times = notes.map((note) => note?.mtimeMs ?? 0);
  return {
    id: [folder?.ino ?? 0, folder?.birthtimeMs ?? 0, ...times].join(" "),
    changedAt: folder?.mtimeMs ?? 0,
  };
}

export const hashOf = async (dir: string, lockfile: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(join(dir, lockfile)))
    .digest("hex");

export const isSameFolder = (
  { folder }: Pick<Installed, "folder">,
  now: InstalledFolder,
): boolean => folder?.id === now.id && folder.changedAt === now.changedAt;

/** What to type to install them. What is left of half an install has to go first. */
export const installByHand = ({
  dir,
  command,
  why,
}: Pick<NeededInstall, "dir" | "command" | "why">): string =>
  `${asTyped(["cd", dir])} && ${byHandThere({ command, why })}`;

/** The same in that folder. */
export const byHandThere = ({ command, why }: Pick<NeededInstall, "command" | "why">): string =>
  `${why === "unfinished" ? "rm -rf node_modules && " : ""}${asTyped(command)}`;

export const chooseInstall = (main: string): string =>
  `portmates setup ${main} --install-in-worktrees on`;

/** What Portmates offers to a person whose worktree has no packages. */
export const offerInstall = (main: string | null): string =>
  main === null
    ? "Portmates can do that itself when a worktree starts. To choose it, run " +
      "`portmates setup --install-in-worktrees on` in the main checkout."
    : `Portmates can do that itself when a worktree of ${main} starts. To choose it: ` +
      chooseInstall(main);

export const beginsInstall = (name: string, command: string[]): string =>
  `Installing the packages of ${name} with: ${asTyped(command)}`;

/** "Installed in 11 seconds." */
export const endsInstall = (ms: number): string => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `Installed in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
};

const FAILED = "because installing its packages";

export type InstallFailure =
  | { kind: "ended"; code: number }
  /** It took longer than this. */
  | { kind: "slow"; minutes: number }
  | { kind: "program"; reason: string };

/** How each package manager says that a lockfile doesn't fit, and that it was told to leave it. */
const OUTDATED = [
  /lockfile had changes, but lockfile is frozen/i,
  /can only install packages when your package\.json and/i,
  /ERR_PNPM_(OUTDATED_LOCKFILE|LOCKFILE_CONFIG_MISMATCH|FROZEN_LOCKFILE)/,
  /YN0028|lockfile would have been modified by this install/i,
  /lockfile needs to be updated, but yarn was run with/i,
];

/** Why a project wasn't started. `printed`: by the install, or null when nobody kept that. */
export function explainFailure(
  name: string,
  { dir, lockfile, command }: Pick<NeededInstall, "dir" | "lockfile" | "command">,
  failure: InstallFailure,
  printed: string | null,
): string {
  const again = `run \`portmates start ${name}\` again.`;
  // What it left is cleared away by the next start, and this is only to see what is wrong.
  const byHand = `${asTyped(["cd", dir])} && ${asTyped(command)}`;
  if (failure.kind === "slow") {
    return (
      `${name} wasn't started, ${FAILED} took longer than ${failure.minutes} minutes. So ` +
      `Portmates ended that.\nTo see what it waits for, run it yourself: ${byHand}`
    );
  }
  const first = `${name} wasn't started, ${FAILED} failed.`;
  if (failure.kind === "program") {
    return `${first}\n${failure.reason} Once that is right, ${again}`;
  }
  const isOutdated = printed !== null && OUTDATED.some((words) => words.test(printed));
  if (isOutdated) {
    return (
      `${first}\nIts ${lockfile} doesn't match its package.json. Whoever changed the packages ` +
      `has to update it: Portmates never does. After that, ${again}`
    );
  }
  return `${first}\nTo see what is wrong, run it yourself: ${byHand}\nOnce that is right, ${again}`;
}

/** A start in the background came to nothing because of its packages. */
export class InstallFailed extends PortmatesError {}

export const stoppedInstalling = (name: string): string =>
  `${name} was stopped while its packages were installed, so it didn't start.`;

/**
 * What to tell whoever started a project in the background when its packages weren't
 * installed, from what the run printed. Null when that isn't why it ended.
 */
export function failedInstall(name: string, output: string): string | null {
  const said = output.split(/^portmates: /m);
  const last = said.at(-1)?.trim() ?? "";
  if (last === stoppedInstalling(name)) return last;
  if (!last.startsWith(`${name} wasn't started, ${FAILED}`)) return null;
  const [first, ...rest] = last.split("\n");
  const printed = lastLines(printedByInstall(output));
  const quote = printed && [
    "The last it printed:",
    ...printed.split("\n").map((one) => `  ${one}`),
  ];
  return [first, ...(quote || []), ...rest].join("\n");
}

/** What the package manager itself printed: all after the line in which Portmates begins it. */
export function printedByInstall(output: string): string {
  const said = output.split(/^portmates: /m);
  const begun = said.findLast((part) => part.startsWith("Installing the packages of "));
  return begun?.slice(begun.indexOf("\n") + 1) ?? "";
}
