import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { listProcesses } from "../processes.ts";
import { PortmatesError } from "../types.ts";
import { type Build, isNewer } from "./build.ts";
import { type Lock, lockFile, readStatus, takeLock } from "./lock.ts";

const LSOF = "/usr/sbin/lsof";
const GIVE_UP_MS = 9000;
/** A proxy closes its connections for a second at most, and then ends. */
const GRACE_MS = 3000;
const POLL_MS = 5;
const ATTEMPTS = 3;

/**
 * Takes the lock, and ends an older build's proxy for it. Null when another proxy has
 * it that is as good. Call it with everything else done: nothing answers at the
 * projects' addresses from here until the new proxy listens.
 */
export async function takeOver(
  build: Build,
  log: (message: string) => void,
  graceMs = GRACE_MS,
): Promise<Lock | null> {
  const deadline = performance.now() + GIVE_UP_MS;
  let asked = { pid: 0, at: 0, forced: false };
  let failures = 0;
  while (performance.now() < deadline) {
    const lock = takeLock();
    if (lock) return lock;
    // Null while one starts, and for an instant when somebody only looks.
    const running = readStatus();
    if (running) {
      // Looked at each time, since another one may have got there first.
      if (!isNewer(build, running)) return null;
      const { pid } = running;
      const again = asked.pid === pid;
      if (!again || (!asked.forced && performance.now() - asked.at > graceMs)) {
        if (await end(pid, again ? "SIGKILL" : "SIGTERM")) {
          log(`${again ? "forced" : "asked"} the older proxy (pid ${pid}) to end`);
          asked = { pid, at: performance.now(), forced: again };
        } else if (++failures === ATTEMPTS) {
          const message = `the older proxy (pid ${pid}) was kept, because it couldn't be checked`;
          log(message);
          throw new PortmatesError(message);
        }
      }
    }
    await sleep(POLL_MS);
  }
  return null;
}

/** Signals the process that holds the lock. False if it can't be sure that this is `pid`. */
async function end(pid: number, signal: NodeJS.Signals): Promise<boolean> {
  // To kill(2), 0 and negative numbers are whole groups.
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  const startOf = async () => (await listProcesses(pid))[0]?.startedAt;
  const startedAt = await startOf();
  if (startedAt === undefined || !(await hasOpen(pid, lockFile()))) return false;
  if ((await startOf()) !== startedAt) return false;
  // This only gives a status while the lock is held, and whoever takes it empties the
  // file first. Nothing may come between this look and the signal.
  if (readStatus()?.pid !== pid) return false;
  try {
    return process.kill(pid, signal);
  } catch {
    return false; // It ended by itself.
  }
}

/** Whether this process has the file open, which nobody but the proxy has for long. */
function hasOpen(pid: number, file: string): Promise<boolean> {
  const args = ["-w", "-a", "-p", String(pid), "-Fp", "--", file];
  return new Promise((resolve) => {
    execFile(LSOF, args, { timeout: 5000 }, (_error, stdout) => {
      resolve(stdout.split("\n").includes(`p${pid}`));
    });
  });
}
