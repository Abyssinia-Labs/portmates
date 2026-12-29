import {
  closeSync,
  constants,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { home } from "../paths.ts";
import { PortmatesError } from "../types.ts";
import type { Build } from "./build.ts";

// open(2) on macOS can take a lock in the same step. The system lets go of it
// when the process ends, however it ends, so there are no stale locks to judge.
// Node doesn't name these flags.
const SHARED_LOCK = 0x10;
const EXCLUSIVE_LOCK = 0x20;

/** Held by the one background proxy, and holding its status. */
export const lockFile = (): string => join(home(), "proxy.lock");

/**
 * With the build that the proxy belongs to. A proxy from before builds were kept has only
 * the `version`. One without that is older still, and never stops unused projects.
 */
export interface Status extends Partial<Build> {
  pid: number;
  ports: number[];
  /**
   * The projects that nobody has used for a while, by name, and since when. Missing for a
   * proxy that doesn't tell.
   */
  unused?: Record<string, number>;
}

export interface Lock {
  write(status: Status): void;
  release(): void;
}

/** Null while another process holds it. */
export function takeLock(): Lock | null {
  if (process.platform !== "darwin") {
    throw new PortmatesError("The Portmates proxy only runs on macOS. Use it on a Mac.");
  }
  const fd = open(constants.O_RDWR | constants.O_CREAT | EXCLUSIVE_LOCK);
  if (fd === null) return null;
  ftruncateSync(fd);
  return {
    write(status) {
      ftruncateSync(fd);
      writeSync(fd, JSON.stringify(status), 0);
    },
    release() {
      ftruncateSync(fd);
      closeSync(fd);
    },
  };
}

/** The status of the proxy that is up, or null if none is (or it is still starting). */
export function readStatus(): Status | null {
  try {
    const fd = open(constants.O_RDONLY | SHARED_LOCK);
    if (fd !== null) {
      closeSync(fd);
      return null;
    }
    const status = JSON.parse(readFileSync(lockFile(), "utf8")) as Status;
    // A proxy that was killed leaves its status behind. The next one has the lock an instant
    // before it clears the file, and isn't up yet.
    process.kill(status.pid, 0);
    return status;
  } catch {
    return null;
  }
}

/** Tells the proxy that somebody counts on it, so that it doesn't stop as idle just now. */
export function markWanted(): void {
  try {
    const now = new Date();
    utimesSync(lockFile(), now, now);
  } catch {
    // Not there yet: a proxy that is only starting isn't idle.
  }
}

export function lastWanted(): number {
  try {
    return statSync(lockFile()).mtimeMs;
  } catch {
    return 0;
  }
}

function open(flags: number): number | null {
  try {
    return openSync(lockFile(), flags | constants.O_NONBLOCK, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EAGAIN") return null;
    throw error;
  }
}
