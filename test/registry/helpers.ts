import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { registryFile } from "../../src/paths.ts";
import type { Checkout, RegistryState } from "../../src/types.ts";
import { privateRangePort } from "../runner/helpers.ts";

/** A temp folder with its own PORTMATES_HOME, removed after the test. */
export function tempFolder(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "portmates-")));
  const before = process.env.PORTMATES_HOME;
  process.env.PORTMATES_HOME = join(root, "home");
  t.after(() => {
    if (before === undefined) delete process.env.PORTMATES_HOME;
    else process.env.PORTMATES_HOME = before;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/**
 * Moves the registered projects to private ports that no other test has, and returns them. Every
 * registry gives out the first ones that are free, so another test or a real project can get the
 * same a moment later. For tests in which it matters whether something listens there.
 */
export async function useOwnPorts(): Promise<Checkout[]> {
  const state = JSON.parse(readFileSync(registryFile(), "utf8")) as RegistryState;
  for (const mapping of state.checkouts.flatMap(({ ports }) => ports)) {
    mapping.privatePort = await privateRangePort();
  }
  writeFileSync(registryFile(), JSON.stringify(state));
  return state.checkouts;
}

export function folder(...parts: string[]): string {
  const dir = join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function config(dir: string, value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  writeFileSync(join(dir, "portmates.json"), text);
}

/** Runs git without the person's own settings. */
export function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdio: "pipe",
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
}

export function repository(...parts: string[]): string {
  const dir = folder(...parts);
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  return dir;
}
