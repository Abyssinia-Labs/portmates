/** What `portmates setup` turns on or off for worktrees: installing packages, and clean-up. */
import { DAILY_NAME, HOUR } from "../clean-up/daily.ts";
import { KEPT_DAYS } from "../clean-up/kept.ts";
import { findGit, findProject } from "../config.ts";
import { findPackagePlace } from "../dependencies.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import { asTyped, type Context, printable, UsageError } from "./context.ts";

/** What is on or off for all worktrees of a project. */
export type Switch = "--install-in-worktrees" | "--clean-up";

const CHOSEN = {
  "--install-in-worktrees": "Whether worktrees install their packages is",
  "--clean-up": "Whether finished worktrees are cleaned up is",
};

/** Undefined when it wasn't given. */
export function readSwitch(which: Switch, typed: string[]): boolean | undefined {
  const [first, ...others] = typed;
  if (first === undefined) return undefined;
  if (others.length > 0 || (first !== "on" && first !== "off")) {
    throw new UsageError(`${which} takes on or off.`);
  }
  return first === "on";
}

/** Throws in a worktree and outside git, where there is nothing to choose. */
export async function refuseSwitch(
  context: Context,
  dir: string,
  which: Switch,
  isOn: boolean,
): Promise<void> {
  const { name, placeInMain } = await findProject(dir);
  const flag = `${which} ${isOn ? "on" : "off"}`;
  if (placeInMain !== undefined) {
    const { checkouts } = await context.registry.read();
    const main = checkouts.find((checkout) => checkout.dir === placeInMain)?.name;
    const own = checkouts.find((checkout) => checkout.dir === dir)?.name;
    const there = main === undefined ? `${asTyped(["cd", placeInMain])} && ` : "";
    throw new PortmatesError(
      `Nothing was changed, because ${own ?? name} is a worktree. ${CHOSEN[which]} ` +
        "chosen once for all, on the main checkout: " +
        `${there}portmates setup ${main === undefined ? "" : `${main} `}${flag}`,
    );
  }
  if (!isOn || (await findGit(dir))) return;
  throw new PortmatesError(
    `Nothing was changed, because ${printable(dir)} isn't in a git repository, so it has no ` +
      `worktrees. Run it in the main checkout of a project that has them: portmates setup ${flag}`,
  );
}

/** What was chosen, right after it was. */
export async function sayInstallChoice(
  { out }: Context,
  { name, dir }: Pick<Checkout, "name" | "dir">,
  isOn: boolean,
): Promise<void> {
  if (!isOn) {
    out(
      `The worktrees of ${name} don't install their packages by themselves. One without them ` +
        "isn't started.",
    );
    return;
  }
  const install = (await findPackagePlace(dir))?.install;
  out(
    `The worktrees of ${name} install their packages when they start` +
      (install
        ? `: ${asTyped(install)}`
        : `. But ${printable(dir)} has no lockfile, which says what to install. Nothing is ` +
          "installed in a worktree without one."),
  );
}

/** The line about it in what `portmates setup` shows. Null when there is nothing to install. */
export async function describeInstall(
  dir: string,
  isOn: boolean | undefined,
): Promise<string | null> {
  const install = (await findPackagePlace(dir))?.install;
  if (isOn) {
    const command = install ? `: ${asTyped(install)}` : ", once there is a lockfile";
    return `installed when a worktree starts${command}  (chosen, --install-in-worktrees off takes it back)`;
  }
  return install ? "not installed in worktrees  (--install-in-worktrees on changes that)" : null;
}

/** What was chosen, right after it was. */
export function sayCleanUpChoice(
  { out }: Context,
  { name }: Pick<Checkout, "name">,
  isOn: boolean,
): void {
  if (!isOn) {
    out(
      `The finished worktrees of ${name} stay where they are. What was cleaned up can still come ` +
        "back: portmates restore",
    );
    return;
  }
  out(
    `The finished worktrees of ${name} are cleaned up once a day, at ${HOUR}:00 or when the Mac ` +
      "wakes after that: those whose work is in main and that nobody used for 2 days. Local " +
      `branches go once they are merged. Everything can be brought back for ${KEPT_DAYS} days.\n` +
      "To do it now: portmates clean-up run\n" +
      `macOS may tell you about a new background item, ${DAILY_NAME}. It ends when it is through.`,
  );
}

/** The line about it in what `portmates setup` shows. */
export const describeCleanUp = (isOn: boolean): string =>
  isOn
    ? "worktrees are cleaned up once a day  (chosen, --clean-up off takes it back)"
    : "worktrees stay until you delete them  (--clean-up on changes that)";
