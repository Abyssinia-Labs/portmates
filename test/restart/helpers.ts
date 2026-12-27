// The real command line, for projects in a home of their own (test/runner/home.ts).
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { fetchText, isAlive, until } from "../runner/helpers.ts";
import type { realHome } from "../runner/home.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const SERVER = fileURLToPath(new URL("fixtures/server.cjs", import.meta.url));

/** After what a terminal shows of a Ctrl-C. */
const EXIT = /^(?:\^C)*exit (\d+)/m;

type Project = ReturnType<Awaited<ReturnType<typeof realHome>>["project"]>;

export interface Command {
  child: ChildProcess;
  ended: Promise<{ code: number | null; out: string; err: string }>;
}

/** What tests do with a project in its folder, and with the server in fixtures/server.cjs. */
export function inFolder(t: TestContext, project: Project) {
  const { dir, publicPort, privatePort, name } = project;
  const file = (name: string) => join(dir, name);
  // Whatever goes wrong, its end isn't held up.
  t.after(() => rmSync(file("hold"), { force: true }));

  const start = (...args: string[]): Command => {
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const printed = { out: "", err: "" };
    child.stdout.setEncoding("utf8").on("data", (data) => {
      printed.out += data;
    });
    child.stderr.setEncoding("utf8").on("data", (data) => {
      printed.err += data;
    });
    return { child, ended: once(child, "close").then(([code]) => ({ code, ...printed })) };
  };
  const portmates = (...args: string[]) => start(...args).ended;

  return {
    ...project,
    start,
    portmates,
    file,
    command: (text: string) => ["node", SERVER, String(publicPort), text],
    /** The pid of the server that answers, once one does that isn't `other`. */
    server: async (other?: number): Promise<number> => {
      const found = await until("the server", async () => {
        const [, pid] = / (\d+) /.exec((await fetchText(privatePort)) ?? "") ?? [];
        return Number(pid) !== other && pid;
      });
      return Number(found);
    },
    /** A restart that goes no further than asking this server to end, until `release`. */
    async held(server: number, ...args: string[]) {
      writeFileSync(file("hold"), "");
      const restart = start("restart", ...args);
      await until("the server to be asked", () => {
        const asked = existsSync(file("asked")) ? readFileSync(file("asked"), "utf8") : "";
        return asked.split("\n").includes(String(server));
      });
      return { ...restart, release: () => rmSync(file("hold")) };
    },
    gone: (pid: number) => until(`${pid} to end`, () => !isAlive(pid)),
    listed: async () => {
      const { out } = await portmates("list", "--json");
      const { projects } = JSON.parse(out) as { projects: Record<string, unknown>[] };
      return projects.find((one) => one.name === name) ?? {};
    },
    /** A request to its own address, through the proxy. */
    ask: async (path: string, headers = {}, method = "GET", body = "") => {
      const host = `${name}.localhost:${publicPort}`;
      const options = { port: publicPort, host: "127.0.0.1", path, method, agent: false };
      const request = http.request({ ...options, headers: { host, ...headers } }).end(body);
      const [response] = (await once(request, "response")) as [http.IncomingMessage];
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk);
      return { status: response.statusCode, body: Buffer.concat(chunks).toString() };
    },
  };
}

/** Runs it in a terminal, as `portmates run -- <command>` typed in a shell. */
export function inTerminal(t: TestContext, dir: string, command: string[]) {
  // The shell itself outlives a Ctrl-C.
  const shell = `trap : INT; stty rows 24 cols 80; "$@"; echo "exit $?"`;
  const child = spawn(
    "/bin/sh",
    ["-c", `cat | /usr/bin/script -q /dev/null /bin/sh -c "$0" sh "$@"`, shell].concat(
      ...[process.execPath, "--no-warnings", CLI, "run", "--"],
      command,
    ),
    { cwd: dir },
  );
  const closed = once(child, "exit");
  const terminal = {
    output: "",
    type: (text: string) => child.stdin.write(text),
    /** The exit code that the shell saw. */
    exit: async () => {
      const [, code] = await until("the exit code", () => EXIT.exec(terminal.output));
      return Number(code);
    },
  };
  child.stdout.setEncoding("utf8").on("data", (data) => {
    terminal.output += data;
  });
  t.after(async () => {
    if (!EXIT.test(terminal.output)) terminal.type("\u0003\u0003\u0003");
    child.stdin.end();
    await closed;
  });
  return terminal;
}
