import { type ChildProcess, spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { onNewLine } from "./background.ts";
import { type Extra, type ExtraRun, PortmatesError } from "./types.ts";

/** A line that goes on for longer is cut into several. The output keeps hardly more than this. */
const LONGEST = 1024 * 1024;
/** How long to wait for the last output of a program that has ended, if something else holds on to it. */
const LAST_WORDS_MS = 500;
const LINE_BREAK = 10;

/** What startInBackground hands to its run: the commands to start beside the project's own. */
export function readExtras(name: string): Extra[] {
  const given = process.env.PORTMATES_EXTRAS;
  if (!given) return [];
  let extras: unknown;
  try {
    extras = JSON.parse(given);
  } catch {
    // Reported below.
  }
  if (Array.isArray(extras) && extras.every(isExtra)) {
    if (new Set(extras.map((extra) => extra.name)).size === extras.length) return extras;
  }
  throw new PortmatesError(
    `What to start beside ${name} can't be understood. Choose it again with: portmates setup ${name}`,
  );
}

function isExtra(value: unknown): value is Extra {
  if (typeof value !== "object" || value === null) return false;
  const { name, command } = value as Partial<Record<keyof Extra, unknown>>;
  return (
    typeof name === "string" &&
    name !== "" &&
    Array.isArray(command) &&
    command.every((part) => typeof part === "string" && !part.includes("\0")) &&
    Boolean(command[0])
  );
}

export interface Extras {
  readonly pids: number[];
  /** What to record: a copy, as things are now. */
  states(): ExtraRun[];
  /** From now on, one that ends is no news. */
  expectEnd(): void;
  /** Asks all to end. Only the commands themselves: they know best what they started. */
  terminate(): void;
  /** When all commands have ended. What they started may still be there. */
  readonly ended: Promise<unknown>;
  /** Waits for the rest of their output. For when their processes are gone. */
  finish(): Promise<void>;
}

/**
 * Starts all extras, each with its output labelled. One that can't be started only
 * counts as failed. `onEnd` hears about those that end while the project goes on,
 * after their last output.
 */
export async function startExtras(
  extras: Extra[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  onOutput: () => void,
  onEnd: (extra: ExtraRun, how: string) => void,
): Promise<Extras> {
  let expected = false;
  const states = new Map<string, ExtraRun["state"]>();
  const children: ChildProcess[] = [];
  const endings: Promise<void>[] = [];
  const outputs: Labelled[] = [];

  const news = (name: string, state: ExtraRun["state"], how: string) => {
    states.set(name, state);
    onEnd({ name, state }, `${printable(name)} ${how}`);
  };
  await Promise.all(
    extras.map(async ({ name, command }) => {
      const [program = "", ...args] = command;
      states.set(name, "running");
      let child: ChildProcess;
      try {
        // As for the project itself: stdin stays open, because some programs quit when it ends.
        child = spawn(program, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
        const output = labelled(name, child, onOutput);
        const ended = new Promise<void>((resolve) => {
          child.once("exit", (code, signal) => {
            resolve();
            if (expected) return;
            states.set(name, code === 0 ? "ended" : "failed");
            const how = signal ? `was ended by ${signal}` : `ended, with code ${code}`;
            void output.complete().then(() => {
              if (!expected) news(name, code === 0 ? "ended" : "failed", how);
            });
          });
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        children.push(child);
        endings.push(ended);
        outputs.push(output);
      } catch (error) {
        const { code, message } = error as NodeJS.ErrnoException;
        const reason = code === "ENOENT" ? `there is no command "${printable(program)}"` : message;
        news(name, "failed", `couldn't be started: ${reason}`);
      }
    }),
  );

  return {
    pids: children.map(({ pid }) => pid as number),
    states: () => extras.map(({ name }) => ({ name, state: states.get(name) ?? "running" })),
    expectEnd() {
      expected = true;
    },
    terminate() {
      for (const child of children) child.kill("SIGTERM");
    },
    ended: Promise.all(endings),
    async finish() {
      await Promise.all(outputs.map((output) => output.complete()));
      for (const output of outputs) output.close();
    },
  };
}

interface Labelled {
  /** When everything it wrote is in the output, or something else keeps its output open. */
  complete(): Promise<void>;
  close(): void;
}

function labelled(name: string, child: ChildProcess, onOutput: () => void): Labelled {
  const streams = [child.stdout, child.stderr].flatMap((stream) => (stream ? [stream] : []));
  const lines = streams.map((stream) => {
    const own = new LabelledLines(name, append);
    stream.on("data", (chunk: Buffer) => {
      own.add(chunk);
      onOutput();
    });
    stream.once("end", () => own.end());
    stream.on("error", () => own.end());
    return own;
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return {
    complete: () => Promise.race([closed, delay(LAST_WORDS_MS, undefined, { ref: false })]),
    close() {
      for (const stream of streams) stream.destroy();
      for (const own of lines) own.end();
    },
  };
}

/** Puts a label in front of each line, and passes on only whole ones. Works on bytes, as they come. */
export class LabelledLines {
  readonly #label: Buffer;
  readonly #write: (lines: Buffer) => void;
  /** The beginning of a line whose end hasn't come yet. */
  #begun: Buffer[] = [];
  #length = 0;

  constructor(name: string, write: (lines: Buffer) => void) {
    this.#label = Buffer.from(`${printable(name)} │ `);
    this.#write = write;
  }

  add(chunk: Buffer): void {
    const whole: Buffer[] = [];
    let from = 0;
    for (let at = chunk.indexOf(LINE_BREAK); at !== -1; at = chunk.indexOf(LINE_BREAK, from)) {
      whole.push(this.#label, ...this.#begun, chunk.subarray(from, at + 1));
      this.#begin();
      from = at + 1;
    }
    if (from < chunk.length) this.#begun.push(chunk.subarray(from));
    this.#length += chunk.length - from;
    if (this.#length > LONGEST) {
      const long = Buffer.concat(this.#begun);
      const end = wholeCharacters(long);
      whole.push(this.#label, long.subarray(0, end), Buffer.from("\n"));
      this.#begin(long.subarray(end));
    }
    // In one go, so that nothing gets in between.
    if (whole.length > 0) this.#write(Buffer.concat(whole));
  }

  /** The last line may have no line break. */
  end(): void {
    if (this.#length === 0) return;
    const line = [this.#label, ...this.#begun, Buffer.from("\n")];
    this.#begin();
    this.#write(Buffer.concat(line));
  }

  #begin(line: Buffer = Buffer.alloc(0)): void {
    this.#begun = [line];
    this.#length = line.length;
  }
}

/** The length without a last UTF-8 character of which only a part is there. */
function wholeCharacters(bytes: Buffer): number {
  for (let back = 1; back <= 3 && back <= bytes.length; back++) {
    const byte = bytes[bytes.length - back] as number;
    if ((byte & 0b1100_0000) === 0b1000_0000) continue;
    const size = byte >= 0b1111_0000 ? 4 : byte >= 0b1110_0000 ? 3 : byte >= 0b1100_0000 ? 2 : 1;
    return size > back ? bytes.length - back : bytes.length;
  }
  return bytes.length;
}

/** Adds whole lines to this process's output, the file that the project itself writes to as well. */
function append(lines: Buffer): void {
  try {
    writeSync(1, Buffer.concat([Buffer.from(onNewLine()), lines]));
  } catch {
    // A full disk is no reason to disturb the project.
  }
}

/** A script can be called anything, also something that moves the cursor. */
export const printable = (name: string): string => name.replace(/\p{C}/gu, "?");
