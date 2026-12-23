import { readFileSync } from "node:fs";

// An older Node has to be able to load this file, so it uses nothing that Node 18 lacks.

/** What to say when Portmates can't run on this Node, or null when it can. */
export function nodeProblem(): string | null {
  const { engines } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { engines: { node: string } };
  const needed = engines.node.replace(/^>=\s*/, "");
  const { node } = process.versions;
  if (!isOlder(node, needed)) return null;
  return (
    `Portmates needs Node ${needed} or newer, and this is Node ${node} (${process.execPath}).\n` +
    "Install a newer one from https://nodejs.org, or choose one in your version manager, and try again."
  );
}

/** Compares by number, so that 22.9 comes before 22.18. */
export function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split(".").map((part) => parseInt(part, 10)));
  for (let i = 0; i < 3; i++) {
    const difference = (a?.[i] || 0) - (b?.[i] || 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}
