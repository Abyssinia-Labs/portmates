import type { ReadStream, WriteStream } from "node:tty";
import { stripVTControlCharacters } from "node:util";
import type { StartWishes } from "../background.ts";
import type { DailyItem } from "../clean-up/daily.ts";
import type { DashboardOptions } from "../dashboard.ts";
import type { LoginItem } from "../login-item.ts";
import type { OtherProxy } from "../proxy/index.ts";
import type { Status as ProxyStatus } from "../proxy/lock.ts";
import type { RunOptions } from "../runner.ts";
import {
  type Checkout,
  type Listener,
  PortmatesError,
  type Program,
  type Registry,
  type RegistryState,
  type StartCommand,
} from "../types.ts";
import type { Browser } from "../window/browser.ts";

/** Everything a command touches outside itself, so tests can pass fakes. */
export interface Context {
  cwd: string;
  /** The person's home folder, shown as ~. */
  homeDir: string;
  version: string;
  registry: Registry;
  isRunning(checkout: Checkout): boolean;
  runProject(options: RunOptions): Promise<number>;
  startInBackground(
    checkout: Checkout,
    start: StartCommand,
    environment?: NodeJS.ProcessEnv,
    wishes?: StartWishes,
  ): Promise<void>;
  /** "" when there is none. */
  readOutput(name: string): Promise<string>;
  removeOutput(name: string): Promise<void>;
  /** Leaves only this message as what the project printed last. */
  replaceOutput(name: string, message: string): Promise<void>;
  /**
   * "all": together with every other project, so that `portmates resume` starts it again.
   * "restart": only to start it again at once.
   */
  stopProject(checkout: Checkout, how?: "one" | "all" | "restart"): Promise<void>;
  stopProgram(program: Program, port: number): Promise<void>;
  findProgram(pid: number): Promise<Program | null>;
  runDashboard(options: DashboardOptions): Promise<number>;
  openWindow(checkout: Checkout): Promise<void>;
  removeProfile(name: string): Promise<void>;
  /** Whether its project window is open. Its profile can't be removed then. */
  isWindowOpen(name: string): Promise<boolean>;
  ensureProxy(): Promise<void>;
  isOurProxy(port: number): Promise<boolean>;
  /** The ports our proxy says it has, without asking them. */
  proxyPorts(): number[];
  /** What our proxy says about itself, or null when it isn't up. */
  proxyStatus(): ProxyStatus | null;
  /** The proxy that is up, when it belongs to another build of Portmates than this. */
  otherProxy(): OtherProxy | null;
  /** Whether anything on this Mac answers on the port. */
  isTaken(port: number): Promise<boolean>;
  findListeners(ports: number[]): Promise<Listener[]>;
  /** The browser for a project's window, or for a new one. Throws, saying what to do, without one. */
  findBrowser(project?: string): Promise<Browser>;
  loginItem: LoginItem;
  /** What macOS runs once a day, only while a project is cleaned up. */
  dailyItem: DailyItem;
  /** Every process on this machine: pid to parent pid. */
  parents(): Promise<Map<number, number>>;
  /** Asks a yes/no question, or null when nobody is there to answer. */
  confirm: ((question: string) => Promise<boolean>) | null;
  /** Where the dashboard can be shown, or null unless both ends are a terminal. */
  terminal: { input: ReadStream; output: WriteStream } | null;
  /** The terminal's width, or null when the output goes to a file or another program. */
  columns: number | null;
  color: boolean;
  /** Whether `err` writes to a terminal, where a running project can wipe what it wrote. */
  errToTerminal: boolean;
  /** Each writes one line, or several. */
  out(text: string): void;
  err(text: string): void;
}

/** A mistake in how the command was typed, as opposed to something that went wrong. */
export class UsageError extends PortmatesError {}

export const address = (checkout: Checkout, port: number): string =>
  `http://${checkout.name}.localhost:${port}`;

/** "localhost:3000 and localhost:3001" */
export const localhosts = (checkout: Checkout): string =>
  onLocalhost(checkout.ports.map((mapping) => mapping.publicPort));

export const onLocalhost = (ports: number[]): string =>
  joined(ports.map((port) => `localhost:${port}`));

/** The ports on which a project has plain localhost, by `portmates use`. */
export const plainPorts = ({ plainLocalhost = [] }: RegistryState, { name }: Checkout): number[] =>
  plainLocalhost.filter((choice) => choice.name === name).map(({ port }) => port);

export const joined = (words: string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Folder and process names can hold anything, including codes that would control the terminal. */
export const printable = (text: string): string => text.replace(/\p{Cc}/gu, "?");

/** A command as it would be typed, for showing. */
export const asTyped = (command: string[]): string =>
  command
    .map((part) =>
      /^[\w@%+=:,./{}-]+$/.test(part) ? part : `'${printable(part).replaceAll("'", "'\\''")}'`,
    )
    .join(" ");

/** "bun run dev, with dev:convex" */
export const withExtras = ({ command, extras = [] }: StartCommand): string =>
  asTyped(command) +
  (extras.length > 0 ? `, with ${joined(extras.map(({ name }) => printable(name)))}` : "");

/** The end of what a project printed, for a message: a few lines, and nothing that moves the cursor. */
export const lastLines = (text: string): string =>
  stripVTControlCharacters(text)
    .split(/[\r\n]+/)
    .map((line) => printable(line).trim())
    .filter((line) => line !== "")
    .slice(-3)
    .map((line) => (line.length > 500 ? `${line.slice(0, 500)}…` : line))
    .join("\n");

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const proxyWarning = ({ name }: Checkout, reason: string): string =>
  `The proxy didn't start, so http://${name}.localhost addresses won't work: ${reason}\n` +
  `The project itself is not affected. Reach it with \`portmates open ${name}\`.`;

const SUGGESTIONS = 5;

/** The checkout with this name. An unknown name lists the ones it might have been. */
export function findByName(state: Pick<RegistryState, "checkouts">, typed: string): Checkout {
  const name = typed.toLowerCase();
  const found = state.checkouts.find((checkout) => checkout.name === name);
  if (found) return found;

  const names = state.checkouts.map((checkout) => checkout.name).sort();
  const similar = names.filter((other) => other.includes(name) || name.includes(other));
  let hint: string;
  if (names.length === 0) {
    hint = "None is registered yet. Start one with `portmates run -- <command>` in its folder.";
  } else if (names.length <= SUGGESTIONS) {
    hint = `There is ${joined(names)}.`;
  } else if (similar.length > 0 && similar.length <= SUGGESTIONS) {
    hint = `Did you mean ${similar.join(" or ")}?`;
  } else {
    hint = "Run `portmates list` to see them all.";
  }
  throw new PortmatesError(`There is no project called "${printable(typed)}". ${hint}`);
}
