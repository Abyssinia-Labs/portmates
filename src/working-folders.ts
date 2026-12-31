/** Which programs have their working directory in a folder. */
import { execFile } from "node:child_process";
import { workingFolders } from "./listeners.ts";
import { isAlive } from "./registry.ts";

export interface FoundProgram {
  pid: number;
  name: string;
  /** False when macOS doesn't say where it works, but its command line names the folder. */
  isSure: boolean;
}

const TIME_LIMIT_MS = 15_000;

/** A program that works in each of these folders or below it, or null. In the same order. */
export async function programsIn(
  dirs: string[],
  options: ListOptions = {},
): Promise<(FoundProgram | null)[]> {
  return (await allProgramsIn(dirs, options)).map(([first = null]) => first);
}

interface ListOptions {
  listCommands?: typeof commandLines;
  listFolders?: typeof workingFolders;
}

/** The same with all of them. One that isn't sure stands alone. */
export async function allProgramsIn(
  dirs: string[],
  { listCommands = commandLines, listFolders = workingFolders }: ListOptions = {},
): Promise<FoundProgram[][]> {
  // In this order, what has no folder either ended meanwhile or can't be looked into.
  const processes = await listCommands();
  const working = await listFolders(AbortSignal.timeout(TIME_LIMIT_MS));
  // Portmates can look into itself, so without that the answer is worth nothing.
  if (!working.has(process.pid)) throw new Error("lsof doesn't see the programs that run.");
  return dirs.map((dir) => {
    const place = comparable(dir);
    const sure = [...working].flatMap(([pid, { command, dir: at }]) =>
      `${comparable(at)}/`.startsWith(`${place}/`)
        ? [{ pid, name: printable(command), isSure: true }]
        : [],
    );
    if (sure.length > 0) return sure;
    // Another user's program is never shown to us, and most of them are macOS' own. Only one
    // that was given the folder is in question.
    const named = processes.find(
      ({ pid, line }) => !working.has(pid) && names(line, place) && isAlive(pid),
    );
    if (!named) return [];
    const program = named.line.trim().split(/\s/)[0] ?? "";
    return [{ pid: named.pid, name: printable(program.split("/").at(-1) ?? ""), isSure: false }];
  });
}

/** Mac disks don't tell capitals apart, and programs write é in two ways. */
const comparable = (path: string): string => path.normalize("NFC").toLowerCase();

const printable = (text: string): string => text.replace(/\p{C}/gu, "?");

function names(line: string, place: string): boolean {
  const text = comparable(line);
  for (let at = text.indexOf(place); at >= 0; at = text.indexOf(place, at + 1)) {
    // Not the folder "shop-fix-2" when it is about "shop-fix".
    if (!/^[\p{L}\p{N}_-]/u.test(text.slice(at + place.length))) return true;
  }
  return false;
}

/** Command lines hold secrets, so they go nowhere from here. */
function commandLines(): Promise<{ pid: number; line: string }[]> {
  return new Promise((resolve, reject) => {
    // Without a UTF-8 locale, ps rewrites any accented letter in a path.
    const options = {
      env: { LC_ALL: "en_US.UTF-8" },
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIME_LIMIT_MS,
    };
    execFile("/bin/ps", ["-axww", "-o", "pid=,command="], options, (error, stdout) => {
      if (error) return reject(error);
      const found = stdout.split("\n").flatMap((each) => {
        const match = /^\s*(\d+) (.*)$/.exec(each);
        return match ? [{ pid: Number(match[1]), line: match[2] ?? "" }] : [];
      });
      resolve(found);
    });
  });
}
