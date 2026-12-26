import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Which Portmates this is. The version alone doesn't tell: it stays the same during development. */
export interface Build {
  version: string;
  /** Of the program's files, so that every copy of one build has the same. */
  hash: string;
  /** When the newest of these files was written, in ms. Only orders builds of one version. */
  changedAt: number;
}

/**
 * The build that is on the disk now. Read anew each time: after an update, a dashboard
 * that stayed open would start the new proxy, so that is the one to compare with.
 */
export function readBuild(): Build {
  // src or dist. Both are one folder below package.json.
  const dir = fileURLToPath(new URL("..", import.meta.url));
  const { version } = JSON.parse(readFileSync(join(dir, "../package.json"), "utf8")) as Build;
  const hash = createHash("sha256");
  let changedAt = 0;
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" });
  for (const file of files.filter((name) => /\.c?[jt]s$/.test(name)).sort()) {
    const path = join(dir, file);
    const content = readFileSync(path);
    hash.update(`${file}\n${content.length}\n`).update(content);
    changedAt = Math.max(changedAt, Math.floor(statSync(path).mtimeMs));
  }
  return { version, hash: hash.digest("hex").slice(0, 16), changedAt };
}

/**
 * Whether `ours` may take the place of a proxy that is up. The version decides, and
 * between builds of the same version, the one whose files were written last. No two
 * builds are each newer than the other, so they can't go on replacing each other.
 */
export function isNewer(ours: Build, running: Partial<Build>): boolean {
  const mine = parseVersion(ours.version);
  if (!mine) return false;
  // Proxies from before versions were kept.
  const other = parseVersion(running.version);
  if (!other) return true;
  const order = compareVersions(mine, other);
  if (order !== 0) return order > 0;
  // Nor did the first ones with a version say which build they are.
  if (typeof running.hash !== "string" || typeof running.changedAt !== "number") return true;
  return ours.hash !== running.hash && ours.changedAt > running.changedAt;
}

/** Whether one version comes after another. False when either isn't a version. */
export function isLater(version: string, than: string): boolean {
  const [a, b] = [parseVersion(version), parseVersion(than)];
  return a !== null && b !== null && compareVersions(a, b) > 0;
}

interface Version {
  numbers: number[];
  /** "beta.1" in 1.2.0-beta.1. Empty for a release. */
  early: string[];
}

function parseVersion(version: unknown): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+.*)?$/.exec(String(version));
  if (!match) return null;
  return { numbers: match.slice(1, 4).map(Number), early: match[4]?.split(".") ?? [] };
}

/** As semver.org orders them. */
function compareVersions(a: Version, b: Version): number {
  for (const [i, number] of a.numbers.entries()) {
    const difference = number - (b.numbers[i] as number);
    if (difference !== 0) return difference;
  }
  // 1.2.0-beta.1 comes before 1.2.0.
  if (a.early.length === 0 || b.early.length === 0) return b.early.length - a.early.length;
  for (const [i, part] of a.early.entries()) {
    const other = b.early[i];
    if (other === undefined) return 1;
    if (part === other) continue;
    const [isNumber, otherIsNumber] = [part, other].map((text) => /^\d+$/.test(text));
    if (isNumber && otherIsNumber) return Number(part) - Number(other);
    if (isNumber !== otherIsNumber) return isNumber ? -1 : 1;
    return part < other ? -1 : 1;
  }
  return a.early.length - b.early.length;
}
