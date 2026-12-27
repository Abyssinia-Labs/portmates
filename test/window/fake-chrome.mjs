// Behaves like Chrome where openWindow can tell: it holds the profile's lock,
// leaves files in it, and a second launch leaves the running one alone and exits.
import { appendFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";

const [log, ...args] = process.argv.slice(2);
appendFileSync(log, `${JSON.stringify(args)}\n`);
const dir = args.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const lock = `${dir}/SingletonLock`;

// Before it has the lock: a test can quit it as soon as that is there.
process.on("SIGTERM", () => {
  rmSync(lock);
  process.exit(0);
});

try {
  symlinkSync(`${hostname()}-${process.pid}`, lock);
} catch {
  process.kill(Number(readlinkSync(lock).split("-").at(-1)), 0);
  process.exit(0);
}
writeFileSync(`${dir}/Local State`, "{}");
setInterval(() => {}, 60_000);
