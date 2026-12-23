import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { isMissing } from "../config.ts";
import { PortmatesError } from "../types.ts";

export function currentFolder(): string {
  try {
    return process.cwd();
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw new PortmatesError("The current folder no longer exists. Go to another one and retry.");
  }
}

/** Every process on this machine: pid to parent pid. */
export async function parents(): Promise<Map<number, number>> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", "pid=,ppid="], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return new Map(
    stdout
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number) as [number, number]),
  );
}

/** Asks in the terminal. Only a clear yes counts; Ctrl-C and Ctrl-D are a no. */
export function confirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    terminal.once("close", () => resolve(false));
    terminal.question(`${question} [y/N] `, (answer) => {
      resolve(/^y(es)?$/i.test(answer.trim()));
      terminal.close();
    });
  });
}
