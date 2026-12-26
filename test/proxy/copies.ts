import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Checkout, RegistryState } from "../../src/types.ts";
import { until } from "./helpers.ts";

const run = promisify(execFile);
export const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The real registry, but reading takes the file as it is, and a process that is there counts as
 * a project that runs, whatever it is.
 */
const FAKE_REGISTRY = `
import { readFileSync } from "node:fs";
import { registryFile } from "./paths.ts";
import type { Checkout, Registry } from "./types.ts";
export * from "./real-registry.ts";
export const openRegistry = (): Registry => ({
  async read() {
    try {
      return JSON.parse(readFileSync(registryFile(), "utf8"));
    } catch {
      return { version: 1, checkouts: [], defaultName: null };
    }
  },
}) as unknown as Registry;
export const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
export const isRunning = ({ run }: Checkout): boolean => run !== null && isAlive(run.pid);
`;

/** The real sources with the fake registry in place. */
export function copySources(to: string): void {
  for (const file of ["src", "package.json", "tsconfig.json", "tsconfig.build.json"]) {
    cpSync(join(root, file), join(to, file), { recursive: true });
  }
  renameSync(join(to, "src/registry.ts"), join(to, "src/real-registry.ts"));
  writeFileSync(join(to, "src/registry.ts"), FAKE_REGISTRY);
}

/** A home folder of its own. Every proxy started from the folder `copies` is stopped at the end. */
export function useHome(t: TestContext, copies: string) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "portmates-home-")));
  const home = join(parent, "home");
  process.env.PORTMATES_HOME = home;
  const pid = (): number | null => {
    try {
      return JSON.parse(readFileSync(join(home, "proxy.lock"), "utf8")).pid as number;
    } catch {
      return null;
    }
  };
  const log = (): string => readFileSync(join(home, "proxy.log"), "utf8");
  const write = (checkouts: Checkout[]): void => {
    const state: RegistryState = { version: 1, checkouts, defaultName: null };
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "registry.tmp"), JSON.stringify(state));
    renameSync(join(home, "registry.tmp"), join(home, "registry.json"));
  };
  t.after(async () => {
    // Not only the one that has the lock: one that lost the race may only now
    // be starting, and would take over. The folder's name is in their command.
    await until("every proxy has stopped", async () => {
      const { stdout } = await run("/bin/ps", ["-axo", "pid=,command="]);
      const left = stdout.split("\n").filter((line) => line.includes(`${copies}/`));
      for (const line of left) {
        try {
          process.kill(Number.parseInt(line, 10), "SIGTERM");
        } catch {
          // It stopped by itself.
        }
      }
      return left.length === 0;
    });
    rmSync(parent, { recursive: true, force: true });
  });
  return { home, pid, log, write };
}

export function exists(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** A process to stand in for `portmates run`. */
export function startRunner(t: TestContext): ChildProcess & { pid: number } {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  return child as ChildProcess & { pid: number };
}

export const checkout = (
  name: string,
  pid: number,
  publicPort: number,
  privatePort: number,
): Checkout => ({
  name,
  dir: `/projects/${name}`,
  ports: [{ app: "web", publicPort, privatePort }],
  run: { pid, startedAt: Date.now() },
});
