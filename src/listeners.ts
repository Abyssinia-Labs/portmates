import { execFile } from "node:child_process";
import { connect } from "node:net";
import { type Listener, PortmatesError } from "./types.ts";

const LSOF = "/usr/sbin/lsof";

/** Listening TCP sockets on the given ports. */
export async function findListeners(ports: number[]): Promise<Listener[]> {
  if (ports.length === 0) return [];
  // -F prints one field per line; +c0 keeps long command names whole.
  const args = ["-w", "-nP", "+c0", `-iTCP:${ports.join(",")}`, "-sTCP:LISTEN", "-Fpcn"];
  return parseListeners(await lsof(args));
}

/** Listening TCP sockets of these processes. */
export async function listenersOf(pids: number[]): Promise<Listener[]> {
  if (pids.length === 0) return [];
  const args = ["-w", "-nP", "+c0", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpcn"];
  return parseListeners(await lsof(args));
}

/**
 * What lsof calls a process, and its working folder. Null when it can't look
 * into it, such as when it belongs to another user, or when it has ended.
 */
export async function lookInside(pid: number): Promise<{ command: string; dir: string } | null> {
  const output = await lsof(["-w", "+c0", "-a", "-p", String(pid), "-d", "cwd", "-Fcn"]);
  const field = (letter: string) =>
    output
      .split("\n")
      .find((line) => line.startsWith(letter))
      ?.slice(1);
  const [command, dir] = [field("c"), field("n")];
  return command && dir ? { command: unescapeName(command), dir: unescapeName(dir) } : null;
}

/**
 * The same for every process that it can look into, by process number. What belongs to another
 * user is left out.
 */
export async function workingFolders(
  signal?: AbortSignal,
): Promise<Map<number, { command: string; dir: string }>> {
  const found = new Map<number, { command: string; dir: string }>();
  let pid = 0;
  let command = "";
  for (const line of (await lsof(["-w", "+c0", "-d", "cwd", "-Fpcn"], signal)).split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) pid = Number(value);
    if (line.startsWith("c")) command = unescapeName(value);
    if (line.startsWith("n")) found.set(pid, { command, dir: unescapeName(value) });
  }
  return found;
}

/** Whether something accepts connections on this port of this machine. */
export async function answersOn(port: number): Promise<boolean> {
  const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => canConnect(port, host)));
  return answers.includes(true);
}

export function canConnect(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host, timeout: 1_000 });
    const finish = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

function lsof(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // In the C locale it escapes everything that isn't ASCII, whatever the person's own is.
    const options = { env: { LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024, signal };
    execFile(LSOF, args, options, (error, stdout, stderr) => {
      // lsof exits with 1 when any of the ports has no listener.
      if (!error || (error.code === 1 && stderr.trim() === "")) return resolve(stdout);
      const reason = stderr.trim() || error.message;
      reject(
        new PortmatesError(
          `Couldn't check which programs are using your ports: ${LSOF} failed (${reason}). ` +
            `Run "${LSOF} -v" to see whether it works on this Mac.`,
        ),
      );
    });
  });
}

function parseListeners(output: string): Listener[] {
  const found = new Map<string, Listener>();
  let pid = 0;
  let command = "";
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) pid = Number(value);
    if (line.startsWith("c")) command = unescapeName(value);
    if (!line.startsWith("n")) continue;
    // "127.0.0.1:3000", "[::1]:3000" or "*:3000"
    const match = /^\[?(.+?)\]?:(\d+)$/.exec(value);
    if (!match?.[1]) continue;
    const listener = { pid, command, address: match[1], port: Number(match[2]) };
    // A server on every interface often holds an IPv4 and an IPv6 socket, both "*".
    found.set(`${pid} ${listener.address} ${listener.port}`, listener);
  }
  return [...found.values()];
}

const ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** lsof writes "é" as its bytes, "\xc3\xa9", and a line break or backslash as "\n" and "\\". */
const unescapeName = (name: string): string =>
  name.replace(/((?:\\x[0-9a-f]{2})+)|\\(.)/gi, (_, bytes?: string, letter = "") =>
    bytes
      ? Buffer.from(bytes.replaceAll("\\x", ""), "hex").toString("utf8")
      : (ESCAPES[letter] ?? letter),
  );
