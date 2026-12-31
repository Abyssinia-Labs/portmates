import { areFinished } from "../finished.ts";
import { wasIdle } from "../registry.ts";
import { isBetween } from "../restart.ts";
import { readProjects } from "../status.ts";
import {
  type Checkout,
  IDLE_HOURS,
  type ProjectState,
  type ProjectStatus,
  type RegistryState,
} from "../types.ts";
import { address, asTyped, type Context, joined, plainPorts, printable } from "./context.ts";

export async function list(context: Context, json: boolean): Promise<number> {
  if (json) {
    context.out(JSON.stringify(await forScripts(context), null, 2));
    return 0;
  }
  const state = await context.registry.read();
  const { checkouts } = state;
  const sorted = checkouts.toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const running = sorted.filter((checkout) => context.isRunning(checkout) || isBetween(checkout));
  const stopped = sorted.filter((checkout) => !running.includes(checkout));
  if (context.columns === null) {
    for (const checkout of running) context.out(row(checkout, "running"));
    for (const checkout of stopped) context.out(row(checkout, "stopped"));
    return 0;
  }

  const { out } = context;
  const bold = (text: string) => (context.color ? `\x1b[1m${text}\x1b[22m` : text);
  const dim = (text: string) => (context.color ? `\x1b[2m${text}\x1b[22m` : text);

  if (running.length === 0) {
    out("No project is running. Start one with `portmates run -- <command>` in its folder.");
  }
  for (const [i, checkout] of running.entries()) {
    if (i > 0) out("");
    const plain = plainOf(state, checkout);
    out(bold(checkout.name) + (plain ? dim(`  ${plain}`) : ""));
    for (const { app, publicPort } of checkout.ports) {
      const label = checkout.ports.length > 1 ? dim(`  ${app}`) : "";
      out(`  ${address(checkout, publicPort)}${label}`);
    }
    out(dim(`  ${shortPath(checkout.dir, context.homeDir, context.columns - 2)}`));
  }
  if (stopped.length > 0) {
    out("");
    out(dim("Not running:"));
    for (const line of wrap(
      stopped.map((checkout) => {
        const plain = plainOf(state, checkout);
        return checkout.name + (plain ? ` (${plain})` : "");
      }),
      context.columns - 2,
    )) {
      out(`  ${line}`);
    }
  }
  return 0;
}

/** docs/architecture.md promises this shape: fields may be added, but not changed. */
async function forScripts(context: Context) {
  const [{ projects }, registry] = await Promise.all([
    readProjects(context),
    context.registry.read(),
  ]);
  const { idleHours = IDLE_HOURS } = registry;
  const stopped = projects.filter(({ state, gone }) => !isUp(state) && !gone);
  const verdicts = await areFinished(stopped.map(({ checkout }) => checkout));
  /** Null for what isn't a worktree or is gone, and when git can't tell. */
  const isFinished = (project: ProjectStatus): boolean | null => {
    if (isUp(project.state) && project.checkout.mainDir !== undefined) return false;
    const verdict = verdicts[stopped.indexOf(project)] ?? null;
    return verdict === null ? null : verdict !== false;
  };
  const nameOf = new Map(projects.map(({ checkout }) => [checkout.dir, checkout.name]));
  return {
    version: 1,
    // 0: unused projects aren't stopped.
    idleHours,
    projects: projects.map((project) => {
      const { checkout, state, branch, gone, start, worktreeChoice } = project;
      return {
        name: checkout.name,
        state,
        // Being stopped and started again. Its state is "starting" then.
        restarting: project.restartingSince !== undefined,
        dir: checkout.dir,
        branch: branch ?? null,
        gone: gone === true,
        worktreeOf: (checkout.mainDir !== undefined && nameOf.get(checkout.mainDir)) || null,
        apps: checkout.ports.map(({ app, publicPort, privatePort }) => ({
          app,
          port: publicPort,
          url: address(checkout, publicPort),
          privatePort,
          // Whether `portmates use` sends plain localhost there, once it runs.
          plainLocalhost: plainPorts(registry, checkout).includes(publicPort),
        })),
        // About the run that is going on, so null for one that doesn't run.
        background: isUp(state) ? (checkout.run ?? checkout.restart)?.background === true : null,
        extras: isUp(state) ? (checkout.run?.extras ?? []) : null,
        // It answers on these instead of its own ports, so its portmates.json may be wrong.
        elsewhere: isUp(state) ? (checkout.run?.elsewhere ?? []) : null,
        keepOn: checkout.keepOn === true,
        autostart: checkout.autostart === true,
        // About the last run, so null for one that runs.
        idleStopped: isUp(state) ? null : wasIdle(checkout),
        // It is a stopped worktree whose work is done, so `portmates forget --finished` takes it.
        finished: isFinished(project),
        // About the next one, so null for one that runs.
        start: start
          ? {
              command: asTyped(start.command),
              guessed: start.guessed,
              extras: (start.extras ?? []).map(({ name }) => name),
              // "setup": chosen for this folder. "worktrees": chosen for all worktrees of its main
              // checkout. "last", "main" or "package": as it ran last, or a guess from there.
              from: start.from,
            }
          : null,
        // The script chosen for all worktrees that this one doesn't have, so nothing starts here.
        missingScript: worktreeChoice?.isMissing ? worktreeChoice.script : null,
        // On a main checkout: what was chosen for its worktrees.
        worktreeScript: checkout.worktreeScript ?? null,
        // On a main checkout: whether those install their packages when they start.
        installInWorktrees: checkout.installInWorktrees === true,
        // On a main checkout: whether finished ones are cleaned up once a day.
        cleanUp: checkout.cleanUp === true,
      };
    }),
  };
}

/** "plain localhost:3000 and 3001", or "" when it has that on no port. */
function plainOf(state: RegistryState, checkout: Checkout): string {
  const ports = plainPorts(state, checkout);
  return ports.length > 0 ? `plain localhost:${joined(ports.map(String))}` : "";
}

const isUp = (state: ProjectState): boolean => state !== "stopped" && state !== "failed";

/** For scripts: name, state, addresses and folder, separated by tabs. */
const row = (checkout: Checkout, state: string): string =>
  [
    checkout.name,
    state,
    checkout.ports.map((mapping) => address(checkout, mapping.publicPort)).join(" "),
    printable(checkout.dir),
  ].join("\t");

/** Keeps the end of a path that is too long, since worktrees differ there. */
function shortPath(dir: string, homeDir: string, width: number): string {
  const path = printable(dir.startsWith(`${homeDir}/`) ? `~${dir.slice(homeDir.length)}` : dir);
  return path.length <= width ? path : `…${path.slice(path.length - Math.max(width - 1, 1))}`;
}

function wrap(words: string[], width: number): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 2 + word.length <= width) {
      lines[lines.length - 1] = `${last}, ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}
