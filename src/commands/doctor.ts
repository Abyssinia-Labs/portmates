import { type Look, lookAt, type OwnerOf, publicPorts, whoListens } from "../status.ts";
import type { Checkout, Listener } from "../types.ts";
import { searchProblem } from "./autostart.ts";
import { NOT_FOUND } from "./clean-up.ts";
import { type Context, errorText, joined, printable } from "./context.ts";
import { isGone } from "./forget.ts";

/** Looks for problems and says how to solve them. Changes nothing. */
export async function doctor(context: Context): Promise<number> {
  const { checkouts } = await context.registry.read();
  const ports = await portProblems(context, checkouts);
  const problems = [
    ...(await browserProblems(context, checkouts)),
    ...ports.problems,
    ...(await folderProblems(context, checkouts)),
    ...(await loginProblems(context, checkouts)),
    ...(await dailyProblems(context, checkouts)),
  ];
  for (const problem of problems) context.out(`- ${problem}`);
  if (problems.length === 0) context.out("No problems found.");
  else context.out(`\n${problems.length} ${problems.length === 1 ? "problem" : "problems"} found.`);
  for (const note of [...ports.notes, proxyNote(context)]) {
    if (note !== null) context.out(`\n${note}`);
  }
  return problems.length === 0 ? 0 : 1;
}

/** An update doesn't replace the proxy at once. Until then it still works, so it is no problem. */
function proxyNote({ otherProxy, version }: Context): string | null {
  const proxy = otherProxy();
  if (!proxy) return null;
  const { pid, older } = proxy;
  const whose =
    `Portmates ${proxy.version === null ? "" : printable(String(proxy.version))}`.trim();
  if (older) {
    return (
      `The proxy of an older ${whose} is still running (process ${pid}). The next project you ` +
      "start replaces it. Projects that run keep running."
    );
  }
  return (
    `The proxy of another ${whose} is running (process ${pid}), and this is ${version}. An older ` +
    "one never replaces a newer one. `which -a portmates` shows whether you have several."
  );
}

async function browserProblems(context: Context, checkouts: Checkout[]): Promise<string[]> {
  const problemWith = async (project?: string): Promise<string | null> => {
    try {
      await context.findBrowser(project);
      return null;
    } catch (error) {
      return errorText(error).split("\n").map(printable).join(" ");
    }
  };
  const general = await problemWith();
  if (general !== null) return [`Project windows can't open. ${general}`];
  // A window only opens in the browser that made its profile, which can be gone.
  const own = await Promise.all(checkouts.map(({ name }) => problemWith(name)));
  return own.filter((problem) => problem !== null);
}

async function loginProblems({ loginItem }: Context, checkouts: Checkout[]): Promise<string[]> {
  const marked = checkouts.filter(({ autostart }) => autostart).map(({ name }) => name);
  try {
    const problems = await loginItem.problems(marked);
    // What a login would find only matters for an item that is in order.
    if (problems.length > 0 || marked.length === 0) return problems;
    const problem = searchProblem(await loginItem.check());
    return problem === null ? [] : [problem];
  } catch (error) {
    return [`The login item could not be checked: ${errorText(error)}`];
  }
}

async function dailyProblems({ dailyItem }: Context, checkouts: Checkout[]): Promise<string[]> {
  const isNeeded = checkouts.some(({ cleanUp }) => cleanUp);
  try {
    const problems = await dailyItem.problems(isNeeded);
    if (problems.length > 0 || !isNeeded) return problems;
    return (await dailyItem.check()) === "no" ? [NOT_FOUND] : [];
  } catch (error) {
    return [`The daily clean-up could not be checked: ${errorText(error)}`];
  }
}

async function folderProblems({ isRunning }: Context, checkouts: Checkout[]): Promise<string[]> {
  const are = await Promise.all(checkouts.map(isGone));
  const gone = checkouts.filter((_, i) => are[i]);
  const [first] = gone;
  if (!first) return [];
  if (gone.length === 1) {
    return [
      `${first.name}: its folder is gone (${printable(first.dir)}). ` +
        `If that is for good, run \`portmates forget ${first.name}\`.`,
    ];
  }
  const names = (some: Checkout[]) => joined(some.map(({ name }) => name));
  // `forget --gone` leaves these out.
  const running = gone.filter(isRunning);
  const isOne = running.length === 1;
  return [
    `The folders of ${gone.length} projects are gone: ${names(gone)}. If that is for good, run ` +
      "`portmates forget --gone`. It shows the folders and asks first." +
      (running.length === 0
        ? ""
        : ` It leaves out ${names(running)}, which still ${isOne ? "runs" : "run"}: stop ` +
          `${isOne ? "it" : "them"} first.`),
  ];
}

/** Problems, and what only matters once a project that is stopped now is started. */
async function portProblems(
  context: Context,
  checkouts: Checkout[],
): Promise<{ problems: string[]; notes: string[] }> {
  const mappings = checkouts.flatMap((checkout) => checkout.ports);
  const shared = publicPorts(checkouts);

  const running = checkouts.filter(context.isRunning);
  const look = (ports: number[]) => lookAt(ports, running, context);
  const { isOurProxy, isTaken } = context;

  const needed = new Set(running.flatMap(({ ports }) => ports.map((port) => port.publicPort)));
  /** The stopped projects that a port belongs to, when no running one needs it. */
  const waiting = (port: number): Checkout[] =>
    needed.has(port)
      ? []
      : checkouts.filter(({ ports }) => ports.some(({ publicPort }) => publicPort === port));

  const problems: string[] = [];
  const notes: string[] = [];
  const kept: number[] = [];
  let found: Look;
  try {
    found = await look([...shared, ...mappings.map((mapping) => mapping.privatePort)]);
    for (const port of shared) {
      const who = await whoListens(port, found, (port) => look([port]), isOurProxy, isTaken);
      for (const { owner, listener } of who.projects) problems.push(escaped(owner, listener));
      const strangers = strangerProblems(port, who.others, who.proxy);
      if (who.proxy && strangers.length === 0 && !needed.has(port)) kept.push(port);
      if (waiting(port).length > 0 && !who.proxy) {
        if (strangers.length > 0) notes.push(spare(port, programs(who.others), waiting(port)));
        else if (who.unseen) notes.push(spare(port, "a program of another user", waiting(port)));
      } else {
        problems.push(...strangers);
        if (who.unseen) problems.push(unseen(port));
      }
    }
  } catch (error) {
    problems.push(`The ports could not be checked: ${errorText(error)}`);
    return { problems, notes };
  }
  const { listeners, ownerOf } = found;
  const on = (port: number) => listeners.filter((listener) => listener.port === port);

  for (const checkout of checkouts) {
    for (const { privatePort, publicPort } of checkout.ports) {
      problems.push(
        ...privateProblems(
          checkout,
          publicPort,
          on(privatePort),
          ownerOf,
          context.isRunning(checkout),
        ),
      );
    }
  }
  if (kept.length > 0) notes.push(keeps(kept, running.length > 0));
  return { problems: [...new Set(problems)], notes };
}

/** A port that is another program's, but that no running project needs either. */
const spare = (port: number, holder: string, stopped: Checkout[]): string => {
  const [first] = stopped;
  const isOne = stopped.length === 1;
  return (
    `Port ${port} is held by ${holder}. That is fine for now: only stopped projects use the port. ` +
    `Stop that program before you start ${isOne ? first?.name : "one of them"}.`
  );
};

/** So that somebody who wants a port for something else can find out who has it. */
const keeps = (ports: number[], isAnyRunning: boolean): string => {
  const which = joined(ports.map((port) => `localhost:${port}`));
  return (
    `Portmates also listens on ${which}, so that stopped projects can be started from their ` +
    "addresses. To use a port for something else, " +
    (isAnyRunning
      ? "stop all projects with `portmates stop --all`, which gives the ports back."
      : "run `portmates stop --all`, which gives the ports back.")
  );
};

const escaped = ({ name }: Checkout, listener: Listener): string =>
  `${name}: ${program(listener)} listens on port ${listener.port} itself instead of its private ` +
  `port. If it isn't a Node program, put {${listener.port}} where its command takes the port, ` +
  `for example \`--port {${listener.port}}\`.`;

const unseen = (port: number): string =>
  `Port ${port} is held by a program that macOS doesn't show to you, usually because it belongs ` +
  "to another user. Portmates' own addresses on it may not work until it stops. To see what it " +
  `is, run \`sudo lsof -nP -iTCP:${port} -sTCP:LISTEN\`.`;

/** Listeners on a public port that belong to no running project: our proxy, or a conflict. */
function strangerProblems(port: number, strangers: Listener[], proxy: boolean): string[] {
  if (strangers.length === 0) return [];
  const held = (holders: Listener[]) =>
    `Port ${port} is held by ${programs(holders)}, so Portmates' own addresses on it may not ` +
    "work. Stop it, or start it through `portmates run`.";
  if (!proxy) return [held(strangers)];

  // Ours listens on 127.0.0.1 and ::1 only, so whatever is on every interface is something else.
  const everywhere = strangers.filter((listener) => !isLoopback(listener));
  if (everywhere.length > 0) return [held(everywhere)];
  if (new Set(strangers.map((listener) => listener.pid)).size < 2) return [];
  return [
    `Port ${port} is shared by ${programs(strangers)}. One of them is Portmates' own proxy; ` +
      "stop the other, or start it through `portmates run`.",
  ];
}

function privateProblems(
  { name }: Checkout,
  publicPort: number,
  listeners: Listener[],
  ownerOf: OwnerOf,
  running: boolean,
): string[] {
  return listeners.flatMap((listener) => {
    const owner = ownerOf(listener);
    if (!running) {
      return [
        `${name} isn't running, but ${program(listener)} listens on its private port ` +
          `${listener.port}. Stop it before starting ${name}.`,
      ];
    }
    if (owner && owner.name !== name) {
      return [
        `${owner.name}: ${program(listener)} listens on port ${listener.port}, which belongs to ` +
          `${name}. Give it another port.`,
      ];
    }
    if (isLoopback(listener)) return [];
    return [
      `${name}: ${program(listener)} listens on every network interface, so other devices can ` +
        `reach port ${listener.port}. Make it listen on 127.0.0.1, for example with ` +
        `\`--host 127.0.0.1 --port {${publicPort}}\`.`,
    ];
  });
}

const isLoopback = ({ address }: Listener): boolean =>
  address === "::1" || address.startsWith("127.");

const program = ({ command, pid }: Listener): string => `${printable(command)} (process ${pid})`;

const programs = (listeners: Listener[]): string => joined([...new Set(listeners.map(program))]);
