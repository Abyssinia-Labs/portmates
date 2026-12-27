/** `portmates setup --install-in-worktrees`: whether worktrees install their packages. */
import { findGit, findProject } from "../config.ts";
import { findPackagePlace } from "../dependencies.ts";
import { type Checkout, PortmatesError } from "../types.ts";
import { asTyped, type Context, printable, UsageError } from "./context.ts";

/** Undefined when it wasn't given. */
export function readInstall(typed: string[]): boolean | undefined {
  const [first, ...others] = typed;
  if (first === undefined) return undefined;
  if (others.length > 0 || (first !== "on" && first !== "off")) {
    throw new UsageError("--install-in-worktrees takes on or off.");
  }
  return first === "on";
}

/** Throws in a worktree and outside git, where there is nothing to choose. */
export async function refuseInstall(context: Context, dir: string, isOn: boolean): Promise<void> {
  const { name, placeInMain } = await findProject(dir);
  const flag = `--install-in-worktrees ${isOn ? "on" : "off"}`;
  if (placeInMain !== undefined) {
    const { checkouts } = await context.registry.read();
    const main = checkouts.find((checkout) => checkout.dir === placeInMain)?.name;
    const own = checkouts.find((checkout) => checkout.dir === dir)?.name;
    const there = main === undefined ? `${asTyped(["cd", placeInMain])} && ` : "";
    throw new PortmatesError(
      `Nothing was changed, because ${own ?? name} is a worktree. Whether worktrees install ` +
        "their packages is chosen once for all, on the main checkout: " +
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
