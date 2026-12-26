import { appendFileSync, mkdirSync, rmSync, statSync, watch } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { type IdleOptions, watchIdle } from "../idle.ts";
import { watchLeftovers } from "../leftovers.ts";
import { home, proxyLogFile, registryFile } from "../paths.ts";
import type { Checkout, Registry } from "../types.ts";
import type { Build } from "./build.ts";
import { lastWanted } from "./lock.ts";
import { describeError, ProxyServer } from "./server.ts";
import { takeOver } from "./takeover.ts";

const CHECK_MS = 1000;
const IDLE_MS = 3 * 60_000;
const MAX_LOG_BYTES = 256 * 1024;

export interface BackgroundOptions {
  registry: Registry;
  isRunning: (checkout: Checkout) => boolean;
  /** Kept in the lock, so that a newer Portmates can tell that this proxy is older. */
  build: Build;
  idleMs?: number;
  /** What it takes to stop projects that nobody uses. */
  unused: Pick<IdleOptions, "ownPids" | "stop">;
}

/**
 * Runs the one proxy of this home folder until no project has run for a while. It stays when
 * the last one was stopped because nobody used it, so that its address can start it again.
 */
export async function runBackground(options: BackgroundOptions): Promise<void> {
  const { registry, isRunning, build, idleMs = IDLE_MS } = options;
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const proxy = new ProxyServer({ registry, isRunning, log });
  // While an older proxy still answers, because nothing does between that one and this.
  await proxy.prepare();
  const lock = await takeOver(build, log);
  // Somebody else started it at the same moment, which is just as good.
  if (!lock) return;

  startLog();
  let unused: Record<string, number> = {};
  const writeStatus = () => lock.write({ pid: process.pid, ports: proxy.ports, ...build, unused });
  let ports = "";
  let lastRunning = Date.now();
  const endLeftovers = watchLeftovers(registry, log);
  const check = async (): Promise<void> => {
    await proxy.sync();
    void endLeftovers();
    if (proxy.anyRunning || proxy.isWaiting) lastRunning = Date.now();
    if (proxy.ports.join() !== ports) {
      ports = proxy.ports.join();
      writeStatus();
    }
  };

  // A project that is only starting now has to be looked up, and can wait for the others.
  await proxy.sync(false);
  await check();
  writeStatus();
  log(`proxy started (pid ${process.pid})`);

  // The lock goes last, so that the next proxy finds the ports free.
  const stop = async (reason: string): Promise<void> => {
    log(`proxy stopped: ${reason}`);
    await Promise.race([proxy.close(), sleep(1000)]);
    lock.release();
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => void stop(signal));
  }
  // One bad request must not take every project's address down.
  process.on("uncaughtException", (error) => log(`unexpected error: ${describeError(error)}`));

  // The registry file is replaced, not written to, so its folder is what to watch.
  const name = basename(registryFile());
  try {
    watch(home(), (_event, file) => {
      if (file === name) void check();
    }).on("error", () => {});
  } catch {
    // The check below notices everything too, only a little later.
  }

  // Here, because there is one proxy for all projects, for as long as any of them runs.
  const idle = watchIdle({
    registry,
    ...options.unused,
    log,
    tell(found) {
      if (isDeepStrictEqual(found, unused)) return;
      unused = found;
      writeStatus();
    },
  });

  // A project that crashed doesn't change the registry, so also look by ourselves.
  for (;;) {
    await sleep(CHECK_MS);
    await check();
    const isWanted = proxy.anyRunning || proxy.isWaiting;
    if (!isWanted && Date.now() - Math.max(lastRunning, lastWanted()) > idleMs) break;
  }
  idle.close();
  // It listens nowhere now. Nothing may come between the look above and this.
  lock.release();
  log("proxy stopped: no project is running");
}

function startLog(): void {
  try {
    if (statSync(proxyLogFile()).size > MAX_LOG_BYTES) rmSync(proxyLogFile());
  } catch {
    // There is no log yet.
  }
}

function log(message: string): void {
  try {
    appendFileSync(proxyLogFile(), `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
  } catch {
    // A full disk is no reason to stop.
  }
}
