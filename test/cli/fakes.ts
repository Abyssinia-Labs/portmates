import type { Context } from "../../src/commands/context.ts";
import { main } from "../../src/commands/index.ts";
import { openRegistry } from "../../src/registry.ts";
import type { Checkout, Listener } from "../../src/types.ts";

export interface Fake {
  context: Context;
  /** Calls to the other parts, in order: "openWindow shop". */
  calls: string[];
  running: Set<string>;
  listeners: Listener[];
  /** Runs a command line and returns what it printed. */
  portmates(...argv: string[]): Promise<{ code: number; out: string; err: string }>;
}

/**
 * For tests that read the status of projects on port 3000: with this it is our proxy that has
 * the port. Otherwise the real one would be asked, which people's projects use.
 */
export const proxyOn3000 = {
  isOurProxy: async () => true,
  proxyPorts: () => [3000],
} satisfies Partial<Context>;

/** The real registry in the test's own PORTMATES_HOME, with everything else faked. */
export function fake(cwd: string, overrides: Partial<Context> = {}): Fake {
  const calls: string[] = [];
  const running = new Set<string>();
  const listeners: Listener[] = [];
  const written = { out: "", err: "" };
  const context: Context = {
    cwd,
    homeDir: "/Users/someone",
    version: "1.2.3",
    registry: openRegistry(),
    isRunning: ({ name }) => running.has(name),
    runProject: async ({ checkout, command }) => {
      calls.push(`runProject ${checkout.name}: ${command.join(" ")}`);
      return 0;
    },
    startInBackground: async ({ name }, { command, cwd, extras }, _environment, wishes) => {
      const beside = extras ? ` with ${extras.map((extra) => extra.command.join(" "))}` : "";
      const asked = wishes?.isAsked ? ", installing first" : "";
      calls.push(`startInBackground ${name}: ${command.join(" ")} in ${cwd}${beside}${asked}`);
    },
    readOutput: async () => "",
    removeOutput: async (name) => {
      calls.push(`removeOutput ${name}`);
    },
    replaceOutput: async (name, message) => {
      calls.push(`replaceOutput ${name}: ${message}`);
    },
    loginItem: {
      install: async () => {
        calls.push("install login item");
      },
      remove: async () => {
        calls.push("remove login item");
      },
      problems: async () => [],
      check: async () => "yes",
    },
    dailyItem: {
      install: async () => {
        calls.push("install daily item");
        return [];
      },
      remove: async () => {
        calls.push("remove daily item");
      },
      problems: async () => [],
      check: async () => "yes",
    },
    stopProject: async ({ name }, how) => {
      const why = { one: "", all: " with all", restart: " for a restart" };
      calls.push(`stopProject ${name}${why[how ?? "one"]}`);
    },
    stopProgram: async ({ pid }, port) => {
      calls.push(`stopProgram ${pid} on ${port}`);
    },
    findProgram: async () => null,
    runDashboard: async () => {
      calls.push("runDashboard");
      return 0;
    },
    openWindow: async ({ name }) => {
      calls.push(`openWindow ${name}`);
    },
    removeProfile: async (name) => {
      calls.push(`removeProfile ${name}`);
    },
    isWindowOpen: async () => false,
    ensureProxy: async () => {
      calls.push("ensureProxy");
    },
    isOurProxy: async () => false,
    proxyPorts: () => [],
    proxyStatus: () => null,
    otherProxy: () => null,
    isTaken: async () => false,
    findListeners: async (ports) => listeners.filter(({ port }) => ports.includes(port)),
    findBrowser: async () => ({ name: "Google Chrome", app: "/Google Chrome.app" }),
    parents: async () => new Map(),
    confirm: null,
    terminal: null,
    columns: 80,
    color: false,
    errToTerminal: false,
    out: (text) => {
      written.out += `${text}\n`;
    },
    err: (text) => {
      written.err += `${text}\n`;
    },
    ...overrides,
  };
  return {
    context,
    calls,
    running,
    listeners,
    async portmates(...argv) {
      written.out = "";
      written.err = "";
      const code = await main(argv, context);
      return { code, ...written };
    },
  };
}

export const privatePort = (checkout: Checkout, index = 0): number =>
  checkout.ports[index]?.privatePort ?? 0;
