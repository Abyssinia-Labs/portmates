import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Checkout } from "../../src/types.ts";
import { removeFolder } from "../remove.ts";

const FAKE_CHROME = fileURLToPath(new URL("fake-chrome.mjs", import.meta.url));

/** A temporary PORTMATES_HOME, whose Chromes are stopped before it is deleted. */
export function tempHome(t: TestContext): string {
  // A space and an accent, since real home folders have both.
  const root = mkdtempSync(join(tmpdir(), "portmates window é-"));
  const before = { home: process.env.PORTMATES_HOME, chrome: process.env.PORTMATES_CHROME };
  process.env.PORTMATES_HOME = join(root, "home");
  t.after(async () => {
    restore("PORTMATES_HOME", before.home);
    restore("PORTMATES_CHROME", before.chrome);
    await Promise.all(started.splice(0).map((dir) => quit(dir)));
    await removeFolder(root);
  });
  return root;
}

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const started: string[] = [];

/** Remembers a profile whose Chrome the test starts, so that it is always stopped. */
export function profile(root: string, name: string): string {
  const dir = join(root, "home", "profiles", name);
  started.push(dir);
  return dir;
}

export function lockPid(dir: string): number | null {
  try {
    return Number(readlinkSync(join(dir, "SingletonLock")).split("-").at(-1));
  } catch {
    return null;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stops the Chrome of a temporary profile. Never signals the test's own process. */
export async function quit(dir: string, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const pid = lockPid(dir);
  if (!pid || pid === process.pid || !isAlive(pid)) return;
  process.kill(pid, signal);
  await until(() => !isAlive(pid), "Chrome to stop");
}

export async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A program that keeps Chrome's lock and records how it was started. */
export function fakeChrome(root: string): { launches: () => string[][] } {
  const log = join(root, "launches");
  writeFileSync(log, "");
  process.env.PORTMATES_CHROME = script(
    join(root, "fake chrome"),
    `exec '${process.execPath}' '${FAKE_CHROME}' '${log}' "$@"`,
  );
  return {
    launches: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .slice(0, -1) // Only whole lines: the last one may still be on its way.
        .map((line) => JSON.parse(line)),
  };
}

/**
 * Wraps `program` in a minimal .app, to go through macOS's `open` like the real one.
 * Its program is a script, which says nothing about the processor. Without the priority,
 * a Mac with Rosetta starts it as an Intel program, and the browser in it as well: the
 * first time, macOS then translates all of Chrome, which can take most of a minute.
 */
export function wrapInApp(root: string, program: string, name = "Test Chrome"): string {
  const app = join(root, `${name}.app`);
  const contents = join(app, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  writeFileSync(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>run</string>
<key>CFBundleIdentifier</key><string>dev.portmates.test.${process.pid}.${name.replaceAll(" ", "-")}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
<key>LSBackgroundOnly</key><true/></dict></plist>`,
  );
  script(join(contents, "MacOS", "run"), `exec '${program}' "$@"`);
  return app;
}

export function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

export function checkout(name: string, ...ports: [number, number][]): Checkout {
  return {
    name,
    dir: `/projects/${name}`,
    ports: ports.map(([publicPort, privatePort], i) => ({
      app: `app${i}`,
      publicPort,
      privatePort,
    })),
    run: null,
  };
}

/** Starts a server on a free port of 127.0.0.1 and stops it after the test. */
export async function serve(t: TestContext, server: Server = createServer()): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return (server.address() as AddressInfo).port;
}
