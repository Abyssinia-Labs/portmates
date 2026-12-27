import { homedir } from "node:os";
import { basename } from "node:path";
import { asTyped, printable, withExtras } from "../commands/context.ts";
import { ago as inWords, shellPath } from "../dashboard/text.ts";
import { byHandThere, chooseInstall } from "../install.ts";
import { wasIdle } from "../registry.ts";
import type { Checkout, RunInstall, StartCommand } from "../types.ts";
import { namedOrigin } from "./hosts.ts";
import { escapeHtml, type Page } from "./pages.ts";
import type { Project } from "./projects.ts";
import type { Attempt, Failure, Plan } from "./starts.ts";

/**
 * Where the button posts to, at the project's own address. The proxy answers this one itself,
 * whatever runs there, so that a press never reaches a project.
 */
export const START_PATH = "/.portmates/start";

/** Where a request went, and what the button needs. */
export interface Asked {
  project: Project;
  /** What to open once the project answers: its own address, and the path that was asked for. */
  origin: string;
  path: string;
}

const code = (text: string): string => `<code>${escapeHtml(printable(text))}</code>`;
const tilde = (dir: string): string =>
  dir.startsWith(`${homedir()}/`) ? `~${dir.slice(homedir().length)}` : dir;
const cd = (dir: string): string => escapeHtml(`cd ${shellPath(printable(tilde(dir)))}`);

/** Names and the like. A pair without a text is left out. */
function facts(pairs: [name: string, text: string | null][]): string {
  const rows = pairs.flatMap(([name, text]) =>
    text === null ? [] : [`<dt>${name}</dt><dd>${code(text)}</dd>`],
  );
  return `<dl>${rows.join("")}</dl>`;
}

const aboutStart = (start: StartCommand, install?: string[]): string =>
  facts([
    ["Installs", install ? asTyped(install) : null],
    [install ? "Then runs" : "Runs", withExtras(start)],
    ["Folder", tilde(start.cwd)],
  ]);

const button = (words: string, path: string, token: string): string =>
  `<form method="post" action="${START_PATH}">
<input type="hidden" name="path" value="${escapeHtml(path)}">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<button class="go">${escapeHtml(words)}</button>
</form>`;

const seeWhy = (name: string): string =>
  `To see why, run ${code(`portmates output ${name}`)}, or press <code>o</code> in the dashboard.`;

const ago = (at: number, now: number): string => (now - at < 5000 ? "just now" : inWords(at, now));

/** Why it isn't running, and since when. Markup. */
function whyStopped(checkout: Checkout, now: number): string {
  const { name, run, lastRun } = checkout;
  if (!lastRun) return "It hasn’t been started yet.";
  const { startedAt, endedAt, failed, idleHours } = lastRun;
  if (wasIdle(checkout)) {
    const long =
      idleHours === undefined ? "a while" : `${idleHours} hour${idleHours === 1 ? "" : "s"}`;
    const when = endedAt === undefined ? "" : ` ${ago(endedAt, now)}`;
    return `Nobody used it for ${long}, so Portmates stopped it${when}.`;
  }
  // Nothing noted how it ended: its record is still there.
  if (run !== null || endedAt === undefined) {
    return `It was cut off, as by a restart of the Mac. It was last started ${ago(startedAt, now)}.`;
  }
  if (failed) return `It ended with an error ${ago(endedAt, now)}. ${seeWhy(name)}`;
  return `It was stopped ${ago(endedAt, now)}.`;
}

/**
 * For what no person looks at, such as an image or an open page that keeps asking, and for
 * other users of this Mac, who don't get to see the command and the folder.
 */
export const notRunningPage = ({ name }: Project, port: number, isOtherUser = false): Page => ({
  status: 503,
  title: `${name} isn’t running`,
  body: isOtherUser
    ? `<p>Portmates couldn’t tell that you are the user whose project this is. Start it in a terminal: ${code(`portmates start ${name}`)}</p>`
    : `<p>Open <a href="${escapeHtml(namedOrigin(name, port))}/">its address</a> to start it.</p>`,
});

/** The page with the button, for a project that can be started. */
export function stoppedPage(
  { project, path }: Asked,
  { start, main, install }: Extract<Plan, { kind: "ready" }>,
  token: string,
  { attempt, isStale = false, now = Date.now() }: StoppedDetails = {},
): Page {
  const { name, checkout } = project;
  const page = (title: string, why: string, words: string): Page => ({
    status: isStale ? 403 : 503,
    title,
    body: `${isStale ? `<p>${STALE}</p>\n` : ""}<p>${why}</p>
${button(words, path, token)}
${aboutStart(start, install)}`,
    posts: true,
  });
  if (attempt?.failure) return page(`${name} didn’t start`, whyFailed(name, attempt), "Try again");
  if (!start.guessed) {
    return page(`${name} isn’t running`, whyStopped(checkout, now), `Start ${name}`);
  }
  const title = checkout.lastRun ? `${name} isn’t running` : `${name} hasn’t run yet`;
  if (start.from === "main") {
    const its = escapeHtml(main ?? "its main checkout");
    return page(
      title,
      `It is a worktree of ${its}, and would start with the same command. If that command ` +
        "pushes to a shared dev backend, this worktree’s code goes there too.",
      main === null ? "Start it like that" : `Start it like ${main}`,
    );
  }
  const { mainDir } = checkout;
  return page(
    title,
    `Portmates found this command in its package.json. ${
      mainDir === undefined
        ? "Is that how it starts?"
        : `It is a worktree of ${escapeHtml(printable(basename(mainDir)))}. If the command pushes ` +
          "to a shared dev backend, this worktree’s code goes there too."
    }`,
    "Start it with this command",
  );
}

interface StoppedDetails {
  attempt?: Attempt | null;
  /** The button was pressed, but on a page that was too old, or for another command. */
  isStale?: boolean;
  now?: number;
}

const STALE = "Nothing was started, because this page was out of date. Press the button again.";

function seconds(ms: number): string {
  const count = Math.max(0, Math.floor(ms / 1000));
  return `${count} second${count === 1 ? "" : "s"}`;
}

function whyFailed(name: string, { failure }: Attempt): string {
  const { kind } = failure as Failure;
  if (kind === "command") {
    const { program } = failure as Extract<Failure, { kind: "command" }>;
    return (
      `The command ${code(program)} wasn’t found where your shell looks for programs. If it works ` +
      `in your terminal, start it there: ${code(`portmates start ${name}`)}`
    );
  }
  if (kind === "packages") return `Its packages couldn’t be installed. ${seeWhy(name)}`;
  if (kind === "refused") return `Something was in its way. ${seeWhy(name)}`;
  const { withError, afterMs } = failure as Extract<Failure, { kind: "ended" }>;
  const after = afterMs === null ? "" : ` after ${seconds(Math.max(1000, afterMs))}`;
  const ended = withError ? `with an error${after}` : `${after.trim()} before it answered`.trim();
  return `It ended ${ended}. ${seeWhy(name)}`;
}

/** What to do about a project that can't be started from here. No button. */
export function cantStartPage(
  { name, checkout: { dir } }: Project,
  plan: Exclude<Plan, { kind: "ready" }>,
): Page {
  const page = (body: string, title = `${name} can’t start yet`): Page => ({
    status: 503,
    title,
    body,
  });
  switch (plan.kind) {
    case "gone":
      return page(
        `<p>Its folder is gone: ${code(tilde(dir))}</p>
<p>If that is for good, remove the project with ${code(`portmates forget ${name}`)}. If it is on a disk that isn’t connected, connect that and reload this page.</p>`,
        `${name} can’t start`,
      );
    case "unknown":
      return page(`<p>Portmates doesn’t know how to start it. Give it the command once, in a terminal:</p>
<pre>${cd(dir)}
portmates start -- &lt;your dev command&gt;</pre>
<p>If its server isn’t a Node program, write its port in braces where the command takes it, such as ${code(`--port {${plan.port}}`)}.</p>`);
    case "dependencies": {
      const { missing, needed } = plan;
      const why =
        needed?.why === "unfinished"
          ? "were only installed in part."
          : `aren’t installed.${missing.worktree ? " A worktree needs its own." : ""}`;
      const command = needed ? byHandThere(needed) : asTyped(missing.install);
      const main = needed?.main;
      return page(`<p>Its dependencies ${why} Install them, then reload this page:</p>
<pre>${cd(missing.dir)}
${escapeHtml(command)}</pre>${
        main
          ? `\n<p>Or have the worktrees of ${escapeHtml(main)} install them when they start:</p>
<pre>${escapeHtml(chooseInstall(main))}</pre>`
          : ""
      }`);
    }
    case "port":
      return page(ownWords(plan.why));
    case "problem":
      return page(ownWords(plan.message));
  }
}

/** A message for the terminal, where `these` are commands, or a line of its own is one. */
const ownWords = (message: string): string =>
  message
    .split("\n")
    .map((line) => {
      const text = escapeHtml(printable(line));
      if (/^(portmates |\{)/.test(line)) return `<pre>${text}</pre>`;
      const marked = text.replace(/`([^`]+)`/g, "<code>$1</code>");
      return `<p>${marked.replace(/: (portmates .+)$/, ": <code>$1</code>")}</p>`;
    })
    .join("\n");

/** What a page that waits opens. What comes after the path can hold codes, and others may see it. */
function opens({ origin, path }: Pick<Asked, "origin" | "path">): string {
  const [place = "/", query] = path.split("?");
  return `${origin.replace("http://", "")}${place}${query ? "?…" : ""}`;
}

/** While its packages are installed. Without `install`, for whoever may not see the commands. */
export function installingPage(
  { project: { name, checkout }, origin, path }: Asked,
  since: number,
  install: RunInstall | undefined,
  canRetry: boolean,
): Page {
  return {
    status: 503,
    title: `${name} is installing its packages`,
    body: `<p>It has been ${seconds(Date.now() - since)}. ${
      canRetry
        ? "It starts after that, and this page then opens the address you asked for."
        : "It starts after that. Try again in a moment."
    }</p>
${facts([
  ["Installs", install ? asTyped(install.command) : null],
  ["Then runs", install ? withExtras(install.next) : null],
  ["Opens", canRetry ? opens({ origin, path }) : null],
  ["Output", checkout.run?.background ? `portmates output ${name}` : null],
])}`,
    ...(canRetry && { retry: 2 }),
  };
}

/** Tries again by itself, at the address that was asked for. So that opens once it answers. */
export function startingPage(
  { project: { name, checkout }, origin, path }: Asked,
  since: number,
  start: StartCommand | undefined,
  canRetry: boolean,
): Page {
  const isInTerminal = checkout.run !== null && !checkout.run.background;
  return {
    status: 503,
    title: `${name} is starting`,
    body: `<p>It has been ${seconds(Date.now() - since)}. ${
      canRetry
        ? "This page opens the address you asked for as soon as it answers."
        : "Try again in a moment."
    }</p>
${aboutOpening(name, start, canRetry ? { origin, path } : null, isInTerminal)}`,
    ...(canRetry && { retry: 2 }),
  };
}

/** While it is stopped and started again. Opens what was asked for in the same way. */
export function restartingPage(
  { project: { name, checkout }, origin, path }: Asked,
  since: number,
  start: StartCommand | undefined,
): Page {
  const isInTerminal = checkout.restart?.background === false;
  return {
    status: 503,
    title: `${name} is restarting`,
    body: `<p>It was stopped ${seconds(Math.max(1000, Date.now() - since))} ago to start again. This page opens the address you asked for as soon as it answers.</p>
${aboutOpening(name, start, { origin, path }, isInTerminal)}`,
    retry: 2,
  };
}

/** `asked`: what the page opens by itself, or null when it doesn't. */
function aboutOpening(
  name: string,
  start: StartCommand | undefined,
  asked: Pick<Asked, "origin" | "path"> | null,
  isInTerminal: boolean,
): string {
  return facts([
    ["Runs", start ? withExtras(start) : null],
    ["Opens", asked && opens(asked)],
    ["Output", isInTerminal ? null : `portmates output ${name}`],
  ]);
}

/**
 * After a press for a project that runs by now. Not a redirect: that could lead on to a sign-in
 * elsewhere, and browsers hold the redirects after a form to the policy of the form's page.
 */
export function runningPage({ project: { name }, origin, path }: Asked): Page {
  const url = origin + path;
  return {
    status: 200,
    title: `${name} is running`,
    body: `<p><a href="${escapeHtml(url)}">Open it</a></p>`,
    next: url,
  };
}

/** For a press that didn't come from the button on our own page, as far as can be told. */
export const refusedPage = ({ name }: Project, port: number, isOtherUser = false): Page => ({
  status: 403,
  title: `${name} wasn’t started`,
  body: isOtherUser
    ? `<p>Portmates couldn’t tell that it was you who pressed the button, and not another user of this Mac. Start it in a terminal: ${code(`portmates start ${name}`)}</p>`
    : `<p>Only the button on Portmates’ own page starts a project. Open <a href="${escapeHtml(namedOrigin(name, port))}/">its address</a> and press it there.</p>`,
});
