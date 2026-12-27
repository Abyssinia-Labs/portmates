import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  openSync,
  readSync,
  renameSync,
  writeSync,
} from "node:fs";
import { chmod, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { failedInstall, InstallFailed } from "./install.ts";
import { outputFile } from "./paths.ts";
import { isRunning, openRegistry } from "./registry.ts";
import { type Checkout, PortmatesError, type RunInstall, type StartCommand } from "./types.ts";

/** Longer than the registry's lock and the checks before a command starts can take together. */
const START_MS = 20_000;
/** How much of the output is shown, how much stays when it gets too long, and when that is. */
const SHOWN = 256 * 1024;
const KEPT = 1024 * 1024;
const TOO_LONG = 2 * KEPT;
const TRIM_EVERY_MS = 500;

const LINE_BREAK = 10;
const MARK = "\x1e";
/**
 * Goes in front of what has to begin on a line of its own, in the same write. The
 * project writes to the same file, so nobody can know whether it is in the middle
 * of a line at that moment. Whoever reads the output finds a line break there if
 * it was, and nothing if it wasn't.
 */
const NEW_LINE = `${MARK}\n`;

/** Mostly about the packages of a worktree, which a run can install before its command starts. */
export interface StartWishes {
  /** The id of the restart that this start is a part of. */
  restart?: string;
  /** Install them this time, whatever is chosen for the project. */
  isAsked?: boolean;
  /** Ctrl-C while they are installed stops that, and the project then doesn't start. */
  endsWithCtrlC?: boolean;
  /** Don't wait for the end of that: the project then starts by itself, or shows as failed. */
  leavesInstall?: boolean;
  /** Called once when it begins, and once more when it has ended well. */
  onInstall?(name: string, install: RunInstall): void;
}

/**
 * Starts a project and its extras without a terminal, so that they go on when the
 * program that asked for it ends. Resolves once its command has started, so after its
 * packages were installed, if that is needed and chosen.
 */
export async function startInBackground(
  checkout: Checkout,
  start: StartCommand,
  /** What the project gets: that of whoever asks, unless it isn't what a terminal has. */
  environment: NodeJS.ProcessEnv = process.env,
  wishes: StartWishes = {},
): Promise<void> {
  const { endsWithCtrlC = false, leavesInstall = false, onInstall } = wishes;
  const { name } = checkout;
  await refuseRunning(name);
  const folder = await stat(start.cwd).catch(() => null);
  if (!folder?.isDirectory()) {
    throw new PortmatesError(
      `Can't start ${name}: its folder ${start.cwd} is gone. ` +
        `If that is meant to be, remove the project with: portmates forget ${name}`,
    );
  }

  const file = outputFile(name);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await chmod(dirname(file), 0o700);
  // The run puts it in its place once it has the checkout. Until then another
  // start may win, whose output this one mustn't replace.
  const ownFile = `${file}.${randomUUID()}`;
  // Appending, so that the file can be shortened while the project writes.
  const output = await open(ownFile, "ax+", 0o600);
  let stopInstall: (() => void) | null = null;
  try {
    const child = launch(start, output.fd, ownFile, environment, wishes);
    const ended = new Promise<void>((resolve, reject) => {
      child.once("exit", () => resolve());
      child.once("error", reject);
    });
    let state: "waiting" | "ended" = "waiting";
    // Not awaited here, but a failure must not go unhandled either.
    const watched = ended.then(() => {
      state = "ended";
    });
    watched.catch(() => {});

    let deadline = Date.now() + START_MS;
    let told: "nothing" | "begin" | "end" = "nothing";
    while (state === "waiting") {
      const { checkouts } = await openRegistry().read();
      const run = checkouts.find((one) => one.run?.pid === child.pid)?.run;
      const install = run?.install;
      if (install && !install.waits && told === "nothing") {
        told = "begin";
        const { endedAt: _, ...begun } = install;
        onInstall?.(name, begun);
      }
      if (install?.endedAt !== undefined && told === "begin") {
        told = "end";
        onInstall?.(name, install);
      }
      // With `start` in it, the command has really started.
      if (run?.start || (install && leavesInstall)) {
        child.unref();
        return;
      }
      if (install && install.endedAt === undefined) {
        // That has a limit of its own.
        deadline = Date.now() + START_MS;
        if (endsWithCtrlC && !stopInstall) {
          stopInstall = () => {
            const stop = openRegistry().noteStop(name, child.pid as number, "one");
            void stop.catch(() => {}).then(() => child.kill("SIGTERM"));
          };
          process.once("SIGINT", stopInstall);
        }
      }
      if (Date.now() > deadline) {
        child.kill("SIGTERM");
        child.unref();
        throw new PortmatesError(
          `${name} hasn't started after ${START_MS / 1000} seconds, so it was stopped. ` +
            "Try it in a terminal to see what it waits for.",
        );
      }
      await Promise.race([watched, delay(25)]);
    }
    if (child.exitCode === 0) return;
    // Another start was quicker.
    await refuseRunning(name);
    const said = withoutMarks(text(tail(output.fd, SHOWN).bytes));
    const aboutPackages = failedInstall(name, said);
    if (aboutPackages !== null) throw new InstallFailed(aboutPackages);
    const lines = lastLines(output.fd);
    throw new PortmatesError(
      lines ? `${name} didn't start:\n${lines}` : `${name} didn't start, and didn't say why.`,
    );
  } finally {
    if (stopInstall) process.off("SIGINT", stopInstall);
    await output.close();
    await rm(ownFile, { force: true });
  }
}

/** The last part of what a background run printed, as it was written. "" when there is none. */
export async function readOutput(name: string): Promise<string> {
  let file: number;
  try {
    file = openSync(outputFile(name), "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
  try {
    return withoutMarks(text(tail(file, SHOWN).bytes));
  } finally {
    closeSync(file);
  }
}

/** Resolves the marks in what a background run printed, see NEW_LINE. */
export const withoutMarks = (output: string): string =>
  output
    .split("\n")
    .filter((line) => line !== MARK)
    .map((line) => (line.endsWith(MARK) ? line.slice(0, -MARK.length) : line))
    .join("\n");

/** For the background run itself: NEW_LINE when its output is such a file, or else nothing. */
export const onNewLine = (): string => (process.env.PORTMATES_OUTPUT ? NEW_LINE : "");

/** Adds a line of Portmates' own to what a project printed in the background, if it did. */
export async function addToOutput(name: string, message: string): Promise<void> {
  // Not created: a project in a terminal has no output here.
  const file = await open(outputFile(name), constants.O_WRONLY | constants.O_APPEND);
  await file.write(`${NEW_LINE}portmates: ${message}\n`).finally(() => file.close());
}

/** Puts a line of Portmates' own in place of a project's output, for a start that never began. */
export async function replaceOutput(name: string, message: string): Promise<void> {
  const file = outputFile(name);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const ownFile = `${file}.${randomUUID()}`;
  await writeFile(ownFile, `portmates: ${message}\n`, { mode: 0o600 });
  await rename(ownFile, file);
}

/** Deletes a project's output. None is fine. */
export async function removeOutput(name: string): Promise<void> {
  await rm(outputFile(name), { force: true });
}

/**
 * For the background run itself, once the checkout is its own: puts its output in
 * place of the previous one, and keeps it from growing without end.
 */
export function adoptOutput(name: string): { close(): void } | null {
  const ownFile = process.env.PORTMATES_OUTPUT;
  if (!ownFile) return null;
  let file: number;
  try {
    renameSync(ownFile, outputFile(name));
    file = openSync(outputFile(name), "r+");
  } catch {
    return null; // The project matters more than what it prints.
  }
  const timer = setInterval(() => shorten(file), TRIM_EVERY_MS);
  timer.unref();
  return {
    close() {
      clearInterval(timer);
      shorten(file);
      closeSync(file);
    },
  };
}

async function refuseRunning(name: string): Promise<void> {
  const { checkouts } = await openRegistry().read();
  const found = checkouts.find((other) => other.name === name);
  if (!found?.run || !isRunning(found)) return;
  throw new PortmatesError(`${name} is already running (process ${found.run.pid}).`);
}

/** `portmates run` in a session of its own, where no terminal can end it or be kept open by it. */
function launch(
  start: StartCommand,
  output: number,
  ownFile: string,
  environment: NodeJS.ProcessEnv,
  { isAsked = false, restart }: StartWishes,
): ChildProcess {
  const { command, cwd, extras = [] } = start;
  // cli.ts next to this file, or cli.js in the build.
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const cli = fileURLToPath(new URL(`./cli.${extension}`, import.meta.url));
  // Set when asked from a terminal that some project opened: this isn't part of that one.
  const env = { ...environment };
  for (const own of ["PORTS", "EXTRAS", "RUN", "INSTALL", "RESTART"])
    delete env[`PORTMATES_${own}`];
  return spawn(process.execPath, ["--no-warnings", cli, "run", "--", ...command], {
    cwd,
    env: {
      ...env,
      PORTMATES_BACKGROUND: "1",
      PORTMATES_OUTPUT: ownFile,
      ...(extras.length > 0 && { PORTMATES_EXTRAS: JSON.stringify(extras) }),
      ...(isAsked && { PORTMATES_INSTALL: "1" }),
      ...(restart !== undefined && { PORTMATES_RESTART: restart }),
    },
    detached: true,
    stdio: ["ignore", output, output],
  });
}

/**
 * Drops the oldest part of an output that got too long. The project appends to
 * the file at the same time, wherever its end is. The new beginning is written
 * before the end is cut off, so a reader never finds the file empty. What the
 * project writes in the instant before the cut is lost: nothing can prevent that.
 */
function shorten(file: number): void {
  try {
    if (fstatSync(file).size <= TOO_LONG) return;
    let { bytes, end } = tail(file, KEPT);
    let length = 0;
    let isWhole = true;
    // The end of the file, then what was written meanwhile, which is soon nothing.
    for (let round = 0; round < 10 && bytes.length > 0; round++) {
      length += writeSync(file, bytes, 0, bytes.length, length);
      isWhole = bytes.at(-1) === LINE_BREAK;
      bytes = read(file, end, fstatSync(file).size);
      end += bytes.length;
    }
    // The rest of this line may be lost, and what comes next isn't part of it then.
    if (!isWhole) length += writeSync(file, NEW_LINE, length);
    ftruncateSync(file, length);
  } catch {
    // A long file is no reason to disturb the project.
  }
}

/** The last `length` bytes at most, from the beginning of a line, or at least of a character. */
function tail(file: number, length: number): { bytes: Buffer; end: number } {
  const { size } = fstatSync(file);
  const start = Math.max(0, size - length);
  const part = read(file, start, size);
  // It was shortened in between.
  if (part.length < size - start && fstatSync(file).size < size) return tail(file, length);
  const end = start + part.length;
  if (start === 0) return { bytes: part, end };
  // Some output is one endless line, and that shouldn't be dropped altogether.
  const lineBreak = part.subarray(0, 8192).indexOf(LINE_BREAK);
  if (lineBreak !== -1) return { bytes: part.subarray(lineBreak + 1), end };
  let first = 0;
  while (first < 3 && ((part[first] ?? 0) & 0b1100_0000) === 0b1000_0000) first += 1;
  return { bytes: part.subarray(first), end };
}

function read(file: number, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  return buffer.subarray(0, readSync(file, buffer, 0, buffer.length, start));
}

/** Leaves out a last character that is only half written. */
const text = (bytes: Buffer): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, { stream: true });

/** The end of what a run said, for an error message: a few lines, and nothing that moves the cursor. */
function lastLines(file: number): string {
  return stripVTControlCharacters(text(tail(file, 16 * 1024).bytes))
    .split(/\r?\n/)
    .map((line) => line.replace(/\p{C}/gu, " ").trim())
    .filter((line) => line !== "")
    .slice(-3)
    .map((line) => (line.length > 500 ? `${line.slice(0, 500)}…` : line))
    .join("\n");
}
