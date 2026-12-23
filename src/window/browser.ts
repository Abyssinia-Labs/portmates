import { execFile, spawn } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { profileDir } from "../paths.ts";
import { PortmatesError } from "../types.ts";
import { ownerOf } from "./profile.ts";

export interface Browser {
  /** "Google Chrome". A program outside an .app goes by its whole path. */
  name: string;
  /** The .app, or a program. */
  app: string;
}

/**
 * Chromium browsers that take --user-data-dir and --host-resolver-rules, best first:
 * Google Chrome, the other stable ones, then early versions. The last never updates
 * itself. Only the first and the last were tried; the others are said to take them.
 */
const BROWSERS = [
  "Google Chrome",
  "Microsoft Edge",
  "Brave Browser",
  "Vivaldi",
  "Chromium",
  "Google Chrome Beta",
  "Google Chrome Dev",
  "Google Chrome Canary",
  "Google Chrome for Testing",
];
const SUGGESTED = "Google Chrome, Microsoft Edge, Brave, Vivaldi or Chromium";

const APPLICATIONS = ["/Applications", join(homedir(), "Applications")];

/**
 * The browser for a project's window: the one that made its profile, and before
 * there is one, PORTMATES_CHROME or the first installed. Never another than the
 * one that made it. In a test, Chrome 159's cookies and storage were gone for good
 * after one visit by Chrome for Testing 151.
 * Throws, saying what to do, when there is none.
 */
export async function findBrowser(project?: string, folders = APPLICATIONS): Promise<Browser> {
  const chosen = await chosenBrowser();
  const madeBy = project === undefined ? null : await ownerOf(profileDir(project), project);
  if (madeBy === null) return chosen ?? (await firstInstalled(folders));

  const owner = browserAt(madeBy);
  if (chosen) {
    if (chosen.name === owner.name) return chosen;
    throw new PortmatesError(
      `${project}'s project window belongs to ${owner.name}, but PORTMATES_CHROME names ${chosen.name}.\n` +
        "It only opens there, since another browser would lose its sign-ins. Unset " +
        `PORTMATES_CHROME to open it in ${owner.name}. To use ${chosen.name} instead, run \`portmates forget ${project}\` ` +
        "first, which deletes those sign-ins and the project's record.",
    );
  }
  // It may have moved from one Applications folder to the other.
  const found = await firstUsable([owner.app, ...folders.map((f) => join(f, `${owner.name}.app`))]);
  if (found) return found;
  throw new PortmatesError(
    `${project}'s project window belongs to ${owner.name}, which isn't there any more.\n` +
      "Install it again. To use another browser instead, run " +
      `\`portmates forget ${project}\` first, which deletes the window's sign-ins and the project's record.`,
  );
}

async function chosenBrowser(): Promise<Browser | null> {
  const chosen = process.env.PORTMATES_CHROME;
  if (!chosen) return null;
  // The program inside an .app stands for the app itself.
  const path = chosen.replace(/(\.app)\/Contents\/MacOS\/[^/]+$/, "$1").replace(/\/+$/, "");
  if (await isUsable(path)) return browserAt(path);
  throw new PortmatesError(
    `PORTMATES_CHROME points to ${chosen}, which is not an app or a program.\n` +
      `Set it to the .app of ${SUGGESTED}, or unset it.`,
  );
}

async function firstInstalled(folders: string[]): Promise<Browser> {
  const found = await firstUsable(
    BROWSERS.flatMap((name) => folders.map((folder) => join(folder, `${name}.app`))),
  );
  if (found) return found;
  throw new PortmatesError(
    "No browser for project windows was found in the Applications folders.\n" +
      `Install ${SUGGESTED}, or set PORTMATES_CHROME to where one is.`,
  );
}

async function firstUsable(apps: string[]): Promise<Browser | null> {
  for (const app of apps) if (await isUsable(app)) return browserAt(app);
  return null;
}

const browserAt = (app: string): Browser => ({
  app,
  name: app.endsWith(".app") ? basename(app, ".app") : app,
});

async function isUsable(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (path.endsWith(".app")) return info.isDirectory();
    await access(path, constants.X_OK);
    return info.isFile();
  } catch {
    return false;
  }
}

/**
 * Starts the browser on its own, so it outlives this process. When the profile is
 * already open, it passes the address to the running one and exits.
 */
export async function launchBrowser(
  app: string,
  args: string[],
): Promise<{ failed: () => boolean }> {
  if (app.endsWith(".app")) {
    // Through `open`, macOS asks for camera or microphone access in the
    // browser's name. Started directly, it would ask on behalf of the terminal.
    try {
      await promisify(execFile)("/usr/bin/open", ["-n", "-a", app, "--args", ...args]);
    } catch {
      return { failed: () => true };
    }
    return { failed: () => false };
  }
  let failed = false;
  const child = spawn(app, args, { detached: true, stdio: "ignore" });
  child.once("error", () => {
    failed = true;
  });
  child.once("exit", () => {
    failed = true;
  });
  child.unref();
  return { failed: () => failed };
}
