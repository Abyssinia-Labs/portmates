import { execFile } from "node:child_process";
import { readlinkSync, rmSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { PortmatesError } from "../types.ts";

/** Holds the path of the app that made the profile. Browsers leave it alone. */
const OWNER_FILE = "Portmates Browser";
/** Before there was an OWNER_FILE, project windows only came from Google Chrome. */
const FIRST_OWNER = "/Applications/Google Chrome.app";

export interface ProfileUse {
  open: boolean;
  /** The mapping the open window was launched with, or null if that can't be read. */
  rules: string | null;
  /** The browser's lock on the profile, stale when nothing has it open. */
  lock: string | null;
}

/** One lowercase DNS label: no dots, slashes or anything else a path could use. */
export function checkName(name: string): void {
  if (/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) return;
  throw new PortmatesError(
    `${JSON.stringify(name)} is not a project name. Run \`portmates list\` to see the names.`,
  );
}

/**
 * The app that made a profile, or null while no browser has used it. The profile
 * itself doesn't say: every Chromium browser writes the same files.
 */
export async function ownerOf(path: string, name: string): Promise<string | null> {
  const dir = await ownFolder(path, name);
  if (!dir || !(await isUsed(dir))) return null;
  try {
    return await readFile(join(dir, OWNER_FILE), "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return FIRST_OWNER;
    throw error;
  }
}

/** Whether there is anything in the profile that prepareProfile didn't put there. */
async function isUsed(dir: string): Promise<boolean> {
  return (await readdir(dir)).some((file) => file !== "Default" && file !== OWNER_FILE);
}

/**
 * Creates the profile folder if needed. Its real path is returned, because that
 * is what a running browser is recognised by. Only a profile that no browser has
 * used gets anything written into it: the others' files are never edited.
 */
export async function prepareProfile(
  path: string,
  name: string,
  app: string,
): Promise<{ dir: string; isNew: boolean }> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
  }
  const dir = await ownFolder(path, name);
  if (!dir) throw new PortmatesError(`The browser profile of ${name} disappeared. Try again.`);
  await chmod(dir, 0o700);
  // Also when an earlier browser never started, so it doesn't keep the profile.
  const isNew = !(await isUsed(dir));
  if (isNew) {
    await mkdir(join(dir, "Default"), { recursive: true, mode: 0o700 });
    const preferences = JSON.stringify({ profile: { name } });
    await writeFile(join(dir, "Default", "Preferences"), preferences, { mode: 0o600 });
    await writeFile(join(dir, OWNER_FILE), app, { mode: 0o600 });
  }
  return { dir, isNew };
}

export async function deleteProfile(path: string, name: string): Promise<void> {
  const dir = await ownFolder(path, name);
  if (!dir) return;
  if ((await inspectProfile(dir)).open) {
    throw new PortmatesError(
      `${name}'s window is still open.\n` +
        "Switch to it, quit it with Cmd+Q (closing it is not enough), then try again.",
    );
  }
  // Retries, because the browser's helpers can still be finishing their last writes.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** The real path of a real folder directly inside the real profiles folder, or null. */
async function ownFolder(path: string, name: string): Promise<string | null> {
  const parent = dirname(path);
  try {
    for (const folder of [parent, path]) {
      if (!(await lstat(folder)).isDirectory()) {
        throw new PortmatesError(
          `${folder} is a link or a file, not a folder Portmates made, so it was left alone.\n` +
            "Move it away, then try again.",
        );
      }
    }
    const dir = await realpath(path);
    if (dir === join(await realpath(parent), name)) return dir;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
  throw new PortmatesError(`${path} is not where it should be, so it was left alone.`);
}

/**
 * Whether a browser is using this profile. Every Chromium browser marks that with a
 * SingletonLock link to "<host>-<pid>", which a crash leaves behind, so the process
 * has to prove it is still that browser: by the folder it was given, not its name.
 */
export async function inspectProfile(dir: string): Promise<ProfileUse> {
  const lock = await linkTarget(join(dir, "SingletonLock"));
  const pid = Number(/-(\d+)$/.exec(lock ?? "")?.[1]);
  const command = pid ? await commandOf(pid) : "";
  const isOurs = `${command} `.includes(` --user-data-dir=${dir} `);
  // A second opinion, so an unreadable command never makes an open window look closed.
  const open = isOurs || (lock !== null && (await answers(join(dir, "SingletonSocket"))));
  const rules = / --host-resolver-rules=(MAP \S+ \S+(?:,MAP \S+ \S+)*)/.exec(command)?.[1];
  return { open, rules: (isOurs && rules) || null, lock };
}

/**
 * Removes the lock of a browser that is gone, as seen by inspectProfile. Chrome
 * does so itself, except when the old pid now belongs to another Chrome, such as
 * the person's own. It takes that one for a hung copy, and kills it after 20 s.
 */
export function clearStaleLock(dir: string, staleLock: string): void {
  try {
    // Compared and removed in one go, in case one has started since.
    if (readlinkSync(join(dir, "SingletonLock")) !== staleLock) return;
    for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
      rmSync(join(dir, name), { force: true });
    }
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
}

async function linkTarget(path: string): Promise<string | null> {
  try {
    return await readlink(path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

/** The process's full command line, or "" when there is no such process. */
async function commandOf(pid: number): Promise<string> {
  // Without a UTF-8 locale, ps rewrites any accented letter in the path.
  const env = { ...process.env, LC_ALL: "en_US.UTF-8" };
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], { env }, (_error, stdout) =>
      resolve(stdout.trim()),
    );
  });
}

/** Whether a live browser is behind the profile's socket. */
async function answers(link: string): Promise<boolean> {
  // The link is followed first: a socket path has a length limit that a profile can exceed.
  const path = await linkTarget(link);
  if (!path) return false;
  return new Promise((resolve) => {
    const socket = connect(path);
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;
