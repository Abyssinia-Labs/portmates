import { setTimeout as sleep } from "node:timers/promises";
import { lookAt, whoListens } from "../status.ts";
import { type Checkout, type Listener, PortmatesError } from "../types.ts";
import { address, type Context, errorText, joined, printable } from "./context.ts";

const LOOK_EVERY_MS = 100;
/**
 * The proxy opens a port about a second after a project's run is recorded. When another
 * program had the port, it only tries again after 5 seconds.
 */
const OPEN_MS = 10_000;

/**
 * Says where a project that answers can be reached. Only our proxy leads to it there:
 * whatever else has the port would be taken for the project. Throws when an address
 * doesn't work. `proxyFailure`: why the proxy didn't start, if that is known.
 */
export async function sayWhere(
  context: Context,
  checkout: Checkout,
  proxyFailure: string | null,
  ready = (url: string) => `${checkout.name} is ready at ${url}`,
): Promise<void> {
  const { name, ports } = checkout;
  let failure = proxyFailure === null ? null : Promise.resolve<string | null>(proxyFailure);
  /** It may have ended since the project was started, so this starts it where needed. */
  const startProxy = () => {
    failure ??= context.ensureProxy().then(() => null, errorText);
    return failure;
  };
  const obstacles = await Promise.all(
    ports.map(({ publicPort }) => obstacleOn(context, publicPort, startProxy)),
  );
  const problems: string[] = [];
  for (const [i, { publicPort }] of ports.entries()) {
    const url = address(checkout, publicPort);
    const obstacle = obstacles[i];
    if (obstacle) problems.push(`${url} doesn't lead to it: ${obstacle}`);
    else context.out(ready(url));
  }
  if (problems.length === 0) return;
  throw new PortmatesError(
    [
      `${name} itself runs, but not at ${ports.length > 1 ? "every address" : "its address"}.`,
      ...problems,
      `\`portmates open ${name}\` works all the same: it opens ${name} in a browser window of its ` +
        `own. ${name} was not stopped. Once this is solved, run \`portmates start ${name} --wait\` ` +
        "again.",
    ].join("\n"),
  );
}

/** What keeps our proxy from a port, and what to do about it. Null when it has the port. */
async function obstacleOn(
  context: Context,
  port: number,
  startProxy: () => Promise<string | null>,
): Promise<string | null> {
  const deadline = performance.now() + OPEN_MS;
  for (;;) {
    if (await context.isOurProxy(port)) return null;
    if (await context.isTaken(port)) {
      const holder = await strangerOn(context, port);
      if (holder !== null) return holder;
    } else {
      const failure = await startProxy();
      if (failure !== null) return `Portmates' proxy didn't start. ${printableLines(failure)}`;
    }
    if (performance.now() > deadline) {
      return `Portmates' proxy hasn't opened port ${port}. \`portmates doctor\` may say why.`;
    }
    await sleep(LOOK_EVERY_MS);
  }
}

/** Who else has a port. Null when it is our proxy after all, only slow to answer, or nobody now. */
async function strangerOn(context: Context, port: number): Promise<string | null> {
  const { isOurProxy, isTaken } = context;
  const running = (await context.registry.read()).checkouts.filter(context.isRunning);
  const look = (port: number) => lookAt([port], running, context);
  try {
    const who = await whoListens(port, await look(port), look, isOurProxy, isTaken);
    if (who.proxy) return null;
    const [own] = who.projects;
    if (own) {
      return (
        `port ${port} is in use by ${own.owner.name}, whose ${program(own.listener)} listens there ` +
        `itself. If its command takes a port, put {${port}} there. To stop it, run ` +
        `\`portmates stop ${own.owner.name}\`.`
      );
    }
    if (who.unseen) {
      return (
        `port ${port} is in use by a program that macOS doesn't show to you, usually another ` +
        `user's. To see it, run \`sudo lsof -nP -iTCP:${port} -sTCP:LISTEN\`.`
      );
    }
    const pids = [...new Set(who.others.map(({ pid }) => pid))];
    const proxyPid = context.proxyStatus()?.pid;
    if (pids.length === 0 || (proxyPid !== undefined && pids.includes(proxyPid))) return null;
    const programs = await Promise.all(
      pids.map(async (pid) => {
        const listener = who.others.find((other) => other.pid === pid) as Listener;
        const found = await context.findProgram(pid).catch(() => null);
        return program(listener) + (found?.dir ? `, in ${printable(found.dir)}` : "");
      }),
    );
    return (
      `port ${port} is in use by ${joined(programs)}, so what answers there is something else. ` +
      `If nobody needs that, stop it with: kill ${pids.join(" ")}`
    );
  } catch (error) {
    return `port ${port} is in use by another program. ${printableLines(errorText(error))}`;
  }
}

const program = ({ command, pid }: Listener): string => `${printable(command)} (process ${pid})`;

const printableLines = (text: string): string => text.split("\n").map(printable).join("\n");
