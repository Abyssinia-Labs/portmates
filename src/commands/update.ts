import { constants } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isOlder } from "../node-version.ts";
import { isLater } from "../proxy/build.ts";
import { PortmatesError } from "../types.ts";
import { type Context, lastLines, printable } from "./context.ts";
import {
  anyNpm,
  ask,
  askLatest,
  byHand,
  type Copy,
  exists,
  findManager,
  type Manager,
  type Result,
} from "./package-managers.ts";
import { refreshSkill } from "./skill.ts";

const INSTALL_MS = 5 * 60_000;
const START_MS = 30_000;

/** The copy that is running: the same folder from `src/commands/` and from `dist/commands/`. */
const running = (): Copy => ({
  dir: fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, ""),
  node: process.execPath,
  env: process.env,
});

/**
 * Updates this copy of Portmates with the package manager that installed it. The only
 * command that leads to a connection to anything outside this Mac.
 */
export async function update(context: Context, check: boolean, copy = running()): Promise<number> {
  const { out } = context;
  const installed = await versionIn(copy.dir);
  if (check) return look(context, copy, installed);

  const manager = await findManager(copy);
  const latest = await latestOf(manager);
  const { version } = latest;
  if (!isLater(version, installed)) {
    out(upToDate(installed, version));
    await refreshSkill(context, join(copy.dir, "skill/SKILL.md"));
    return 0;
  }
  refuseOlderNode(latest, copy);
  await refuseReadOnly(manager, version);

  out(`Installed: ${installed}\nLatest:    ${version}\nUpdating with ${manager.name}…`);
  const dir = await install(manager, copy, installed, version);
  out(`Portmates ${version} is installed, and it runs.`);

  const changes = changesBetween(await readText(join(dir, "CHANGELOG.md")), installed, version);
  if (changes) out(`\nWhat changed:\n\n${changes}\n`);
  await replaceProxy(context, { ...copy, dir });
  await refreshSkill(context, join(dir, "skill/SKILL.md"));
  if (dir !== copy.dir) {
    out("If the dashboard is open somewhere, open it again: it is still the old version.");
  }
  return 0;
}

async function look({ out }: Context, copy: Copy, installed: string): Promise<number> {
  let problem: string | null = null;
  const manager = await findManager(copy).catch((error: unknown) => {
    if (!(error instanceof PortmatesError)) throw error;
    problem = error.message;
    return anyNpm(copy);
  });
  const { version } = await latestOf(manager);
  if (!isLater(version, installed)) {
    out(upToDate(installed, version));
    return 0;
  }
  out(`Installed: ${installed}\nLatest:    ${version}`);
  out(problem ?? "Install it with: portmates update");
  return 0;
}

const upToDate = (installed: string, latest: string): string =>
  installed === latest
    ? `Portmates ${installed} is the latest version.`
    : `Portmates ${installed} is newer than the latest release, ${latest}.`;

async function latestOf(manager: Manager): Promise<{ version: string; node: string | null }> {
  const answer = await askLatest(manager);
  if (!("failure" in answer)) return answer;
  const { failure } = answer;
  const { name } = manager;
  if (isMissing(failure)) {
    throw new PortmatesError(
      `The package registry that ${name} is set up for doesn't have Portmates. Look at the ` +
        "registry in your .npmrc, and try again.",
    );
  }
  if (isOffline(failure)) throw new PortmatesError(offline(name));
  throw new PortmatesError(
    `${name} got no usable answer about the latest version of Portmates.${quoted(failure)}\n` +
      "Nothing was changed. Try again later, or see whether your network asks you to sign in first.",
  );
}

/** Downloads and installs it, and makes sure that it runs. Gives the folder that it is in. */
async function install(
  manager: Manager,
  copy: Copy,
  installed: string,
  version: string,
): Promise<string> {
  const spec = `portmates@${version}`;
  if (manager.fetch) {
    const fetched = await ask(manager, manager.fetch(spec), INSTALL_MS);
    if (fetched.code !== 0) {
      throw new PortmatesError(
        `${whyNot(manager, version, fetched)}\nPortmates ${installed} is still installed.`,
      );
    }
  }
  const result = await ask(manager, manager.install(spec), INSTALL_MS);
  const dir = (await manager.locate()) ?? copy.dir;
  const says = await versionFrom({ ...copy, dir });
  if (says === version) return dir;

  const problem =
    result.code === 0
      ? `${manager.name} reported no problem, but Portmates ${version} doesn't run.`
      : whyNot(manager, version, result);
  throw new PortmatesError(
    says === installed
      ? `${problem}\nPortmates ${installed} is still installed.`
      : `${problem}\nPortmates may be incomplete now. Repair it with: ${byHand(manager, version)}`,
  );
}

function whyNot(manager: Manager, version: string, result: Result): string {
  const { name } = manager;
  if (isMissing(result)) {
    return (
      `Portmates ${version} is listed, but can't be downloaded yet. That is usual in the first ` +
      "minutes after a release. Try again in a few minutes."
    );
  }
  if (isOffline(result)) return offline(name);
  return `${name} couldn't install Portmates ${version}.${quoted(result)}`;
}

const isMissing = ({ out, err }: Result): boolean =>
  /\b404\b|\bETARGET\b|no matching version|NO_MATCHING_VERSION|no version matching|find any versions/i.test(
    err + out,
  );

/** Too long without an answer comes to the same. */
const isOffline = ({ code, out, err }: Result): boolean =>
  code === null ||
  /ENOTFOUND|EAI_AGAIN|ECONN(REFUSED|RESET|ABORTED)|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ConnectionRefused|FailedToOpenSocket|META_FETCH_FAIL|NETWORK_ERROR|dns error|trouble with your network/i.test(
    err + out,
  );

const offline = (name: string): string =>
  `${name} couldn't reach its package registry. Check your internet connection and try again.`;

/** What the package manager said last, without what only helps its makers. */
function quoted({ out, err }: Result): string {
  const lines = (err.trim() || out)
    .split("\n")
    .filter((line) => !/^\s*at |complete log of this run/.test(line));
  const said = lastLines(lines.join("\n"));
  return said ? ` It said:\n${said}` : "";
}

/** npm would install it all the same, and then it wouldn't start. */
function refuseOlderNode(latest: { version: string; node: string | null }, { node }: Copy): void {
  if (latest.node === null || !isOlder(process.versions.node, latest.node)) return;
  throw new PortmatesError(
    `Portmates ${latest.version} needs Node ${latest.node} or newer, and this is Node ` +
      `${process.versions.node} (${node}), so nothing was changed. Install a newer Node, and ` +
      "Portmates there with: npm install -g portmates",
  );
}

async function refuseReadOnly(manager: Manager, version: string): Promise<void> {
  for (const folder of manager.folders) {
    if (await exists(folder, constants.W_OK)) continue;
    throw new PortmatesError(
      `You aren't allowed to change ${printable(folder)}, where Portmates is installed, so ` +
        "nothing was changed. Run this, and then `portmates update` again:\n" +
        `  sudo ${byHand(manager, version)}`,
    );
  }
}

async function versionIn(dir: string): Promise<string> {
  const { version } = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  return version;
}

/** What the program itself says, or null when it doesn't run. */
async function versionFrom({ dir, node, env }: Copy): Promise<string | null> {
  const args = ["--no-warnings", join(dir, "dist/cli.js"), "--version"];
  const { code, out } = await ask({ program: node, cwd: "/", env }, args, START_MS);
  return code === 0 ? out.trim() : null;
}

/** The new version's own code starts its proxy. This process has only the old one's loaded. */
const START_PROXY = `
import(process.argv[1]).then((proxy) => proxy.ensureProxy()).catch((error) => {
  console.error(error?.message ?? error);
  process.exitCode = 1;
});`;

async function replaceProxy(context: Context, { dir, node, env }: Copy): Promise<void> {
  const { checkouts } = await context.registry.read();
  const isAnyRunning = checkouts.some((checkout) => context.isRunning(checkout));
  // It also stays up while nothing runs, for projects that were stopped because nobody used them.
  if (!isAnyRunning && context.proxyStatus() === null) return;
  const proxy = pathToFileURL(join(dir, "dist/proxy/index.js")).href;
  const args = ["--no-warnings", "-e", START_PROXY, proxy];
  const { code, err } = await ask({ program: node, cwd: "/", env }, args, START_MS);
  if (code === 0) {
    context.out(
      isAnyRunning
        ? "Your projects keep running, now with the new version's proxy."
        : "The new version's proxy has taken the place of the old one.",
    );
    return;
  }
  context.err(
    `${isAnyRunning ? "Your projects keep running, but the" : "The"} new version's proxy didn't ` +
      `start: ${lastLines(err)}\n` +
      "The next `portmates start` tries again.",
  );
}

const readText = (file: string): Promise<string> => readFile(file, "utf8").catch(() => "");

/** The parts of a changelog about the versions after `from`, up to `to`. */
export function changesBetween(changelog: string, from: string, to: string): string {
  return changelog
    .split(/^## /m)
    .slice(1)
    .filter((part) => {
      const [version = ""] = part.split(/\s/, 1);
      return isLater(version, from) && !isLater(version, to);
    })
    .map((part) => part.split("\n").map(printable).join("\n").trim())
    .join("\n\n");
}
