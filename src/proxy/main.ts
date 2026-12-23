/** The background process: `ensureProxy` starts this file. */
import { listProcesses, projectProcesses } from "../processes.ts";
import { isRunning, openRegistry } from "../registry.ts";
import { stopProject } from "../stop.ts";
import type { Checkout } from "../types.ts";
import { runBackground } from "./background.ts";
import { readBuild } from "./build.ts";

// Whoever started us stops reading once we are up.
process.stderr.on("error", () => {});

async function ownPids(checkouts: Checkout[]): Promise<Map<string, Set<number>>> {
  const all = await listProcesses();
  const own = await Promise.all(
    checkouts.map(async ({ name, run, ports }) => {
      const pid = run?.pid as number;
      const processes = await projectProcesses(all, pid, [pid], ports);
      return [name, new Set(processes.map((process) => process.pid))] as const;
    }),
  );
  return new Map(own);
}

const unused = { ownPids, stop: (checkout: Checkout) => stopProject(checkout, "idle") };

runBackground({ registry: openRegistry(), isRunning, build: readBuild(), unused }).then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
