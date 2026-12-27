/** The program itself. `cli.ts` starts it, after checking which Node this is. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { readOutput, removeOutput, replaceOutput, startInBackground } from "./background.ts";
import { main } from "./commands/index.ts";
import { confirm, currentFolder, parents } from "./commands/system.ts";
import { runDashboard } from "./dashboard.ts";
import { findListeners } from "./listeners.ts";
import { openLoginItem } from "./login-item.ts";
import { ensureProxy, isOurProxy, otherProxy } from "./proxy/index.ts";
import { readStatus as readProxyStatus } from "./proxy/lock.ts";
import { isRunning, openRegistry } from "./registry.ts";
import { runProject } from "./runner.ts";
import { isTaken } from "./status.ts";
import { findProgram, stopProgram, stopProject } from "./stop.ts";
import { findBrowser, isWindowOpen, openWindow, removeProfile } from "./window.ts";

// `portmates list | head` closes the pipe early. That is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit();
});

// When a project's own command runs this, what it starts isn't part of that project: other
// projects, or a project window. They would end with the project if they had its marker.
delete process.env.PORTMATES_RUN;

const { stdin, stdout, stderr, env } = process;
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

process.exitCode = await main(process.argv.slice(2), {
  // Only read when a command needs it, since a deleted folder makes it fail.
  get cwd() {
    return currentFolder();
  },
  homeDir: homedir(),
  version,
  registry: openRegistry(),
  isRunning,
  runProject,
  startInBackground: (checkout, start, restart) =>
    startInBackground(checkout, start, { ...env, ...(restart && { PORTMATES_RESTART: restart }) }),
  readOutput,
  removeOutput,
  replaceOutput,
  stopProject,
  stopProgram,
  findProgram,
  runDashboard,
  openWindow,
  removeProfile,
  isWindowOpen,
  ensureProxy,
  isOurProxy,
  proxyPorts: () => readProxyStatus()?.ports ?? [],
  proxyStatus: readProxyStatus,
  otherProxy,
  isTaken,
  findListeners,
  findBrowser,
  loginItem: openLoginItem(),
  parents,
  confirm: stdin.isTTY && stdout.isTTY ? confirm : null,
  terminal: stdin.isTTY && stdout.isTTY ? { input: stdin, output: stdout } : null,
  columns: stdout.isTTY ? stdout.columns || 80 : null,
  color: stdout.isTTY && !env.NO_COLOR && env.TERM !== "dumb",
  errToTerminal: stderr.isTTY === true,
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
