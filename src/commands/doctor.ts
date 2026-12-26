import { type Look, lookAt, type OwnerOf, publicPorts, whoListens } from "../status.ts";
import type { Checkout, Listener } from "../types.ts";
import { searchProblem } from "./autostart.ts";
import { type Context, errorText, joined, printable } from "./context.ts";
import { isGone } from "./forget.ts";

/** Looks for problems and says how to solve them. Changes nothing. */
export async function doctor(context: Context): Promise<number> {
  const { checkouts } = await context.registry.read();
  const problems = [
    ...(await browserProblems(context, checkouts)),
    ...(await portProblems(context, checkouts)),
    ...(await folderProblems(context, checkouts)),
    ...(await loginProblems(context, checkouts)),
  ];
  for (const problem of problems) context.out(`- ${problem}`);
  if (problems.length === 0) context.out("No problems found.");
  else context.out(`\n${problems.length} ${problems.length === 1 ? "problem" : "problems"} found.`);
  const note = proxyNote(context);
  if (note !== null) context.out(`\n${note}`);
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
          `${isOne ? "it" : "them"} before.`),
  ];
}

async function portProblems(context: Context, checkouts: Checkout[]): Promise<string[]> {
  const mappings = checkouts.flatMap((checkout) => checkout.ports);
  const shared = publicPorts(checkouts);

  const running = checkouts.filter(context.isRunning);
  const look = (ports: number[]) => lookAt(ports, running, context);
  const { isOurProxy, isTaken } = context;

  const problems: string[] = [];
  let found: Look;
  try {
    found = await look([...shared, ...mappings.map((mapping) => mapping.privatePort)]);
    for (const port of shared) {
      const who = await whoListens(port, found, (port) => look([port]), isOurProxy, isTaken);
      for (const { owner, listener } of who.projects) problems.push(escaped(owner, listener));
      problems.push(...strangerProblems(port, who.others, who.proxy));
      if (who.unseen) problems.push(unseen(port));
    }
  } catch (error) {
    return [...problems, `The ports could not be checked: ${errorText(error)}`];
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
  return [...new Set(problems)];
}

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
