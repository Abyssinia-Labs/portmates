import { spawn } from "node:child_process";
import { request } from "node:http";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { home, proxyLogFile } from "../paths.ts";
import { PortmatesError } from "../types.ts";
import { type Build, isNewer, readBuild } from "./build.ts";
import { markWanted, readStatus } from "./lock.ts";
import { HEALTH_PATH, HEALTH_REPLY } from "./server.ts";

const START_TIMEOUT_MS = 10_000;
const HEALTH_TIMEOUT_MS = 1000;

/**
 * Starts the background proxy if it isn't up, and waits until it answers. One of an
 * older Portmates is replaced; if that doesn't work out, it goes on and will do.
 *
 * Call it before or after `setRun`: the proxy follows the registry, and opens a
 * new project's ports within about a second.
 */
export async function ensureProxy(): Promise<void> {
  markWanted();
  const build = buildOnDisk();
  if (await isUp(build)) return;

  const starting = startProcess();
  const deadline = Date.now() + START_TIMEOUT_MS;
  try {
    while (Date.now() < deadline) {
      if (await isUp(build)) return;
      const failure = starting.failure();
      if (failure !== null) {
        if (await isUp(null)) return;
        throw new PortmatesError(
          `The background proxy could not start: ${failure}\nFix that and try again. Its log is ${proxyLogFile()}.`,
        );
      }
      await sleep(25);
    }
  } finally {
    starting.letGo();
  }
  if (await isUp(null)) return;
  const pid = readStatus()?.pid;
  throw new PortmatesError(
    pid
      ? `The background proxy is running but doesn't answer. Stop it with "kill ${pid}" and try again.`
      : `The background proxy did not start within ${START_TIMEOUT_MS / 1000} seconds. Try again, or look at its log: ${proxyLogFile()}.`,
  );
}

/** Whether Portmates' own proxy is what answers on this port. */
export function isOurProxy(port: number): Promise<boolean> {
  return new Promise((done) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: HEALTH_PATH,
      headers: { Host: `portmates.localhost:${port}` },
      agent: false,
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    req.on("error", () => done(false));
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        // Some other server, and maybe an endless reply.
        if (body.length > HEALTH_REPLY.length) res.destroy();
      });
      res.on("error", () => done(false));
      res.on("close", () => done(res.statusCode === 200 && body === HEALTH_REPLY));
    });
    req.end();
  });
}

/** The proxy that is up, when it isn't of this build. `older`: the next start replaces it. */
export interface OtherProxy {
  pid: number;
  version: string | null;
  older: boolean;
}

export function otherProxy(): OtherProxy | null {
  const status = readStatus();
  const build = buildOnDisk();
  if (!status || !build) return null;
  if (status.version === build.version && status.hash === build.hash) return null;
  const { pid, version } = status;
  return { pid, version: version ?? null, older: isNewer(build, status) };
}

/** Null when it is gone, such as after an update to another folder. Then any proxy will do. */
function buildOnDisk(): Build | null {
  try {
    return readBuild();
  } catch {
    return null;
  }
}

/** Whether a proxy is up that needn't be replaced by this build. */
async function isUp(build: Build | null): Promise<boolean> {
  const status = readStatus();
  if (!status || (build && isNewer(build, status))) return false;
  // With no project running it listens nowhere, and holding the lock has to do.
  const port = status.ports[0];
  return port === undefined || (await isOurProxy(port));
}

function startProcess() {
  // main.ts next to this file, or main.js in the build.
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const main = fileURLToPath(new URL(`./main.${extension}`, import.meta.url));
  // The shell leaves it behind at once, so that it is nobody's child. Otherwise
  // it would count as part of the project whose `portmates run` started it.
  const child = spawn("/bin/sh", ["-c", '"$@" &', "sh", process.execPath, "--no-warnings", main], {
    detached: true,
    // Not the project's folder, nor its environment: this process outlives the
    // project, and NODE_OPTIONS could hold the hook that moves its ports.
    cwd: "/",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORTMATES_HOME: resolve(home()) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  let failure: string | null = null;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  child.on("error", (error) => {
    failure = error.message;
  });
  // Closes when the proxy itself has ended. It says nothing if that is because
  // another caller's proxy got there first.
  child.on("close", () => {
    if (stderr.trim()) failure ??= reasonIn(stderr);
  });
  return {
    failure: () => failure,
    letGo() {
      child.stderr.destroy();
      child.unref();
    },
  };
}

/** Our own message, or the line that matters from a crash report. */
function reasonIn(stderr: string): string {
  const lines = stderr.trim().split("\n");
  return lines.find((line) => /^\w*Error\b.*: /.test(line)) ?? (lines[0] as string);
}
