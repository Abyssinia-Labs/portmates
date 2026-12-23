// A home of its own with the real registry, for tests that start projects in the background.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext } from "node:test";
import { readOutput } from "../../src/background.ts";
import { registryFile } from "../../src/paths.ts";
import { readStatus } from "../../src/proxy/lock.ts";
import { openRegistry } from "../../src/registry.ts";
import { stopProject } from "../../src/stop.ts";
import type { Checkout, Extra, StartCommand, StopReason } from "../../src/types.ts";
import { fixture, freePort, isAlive, privateRangePort, until } from "./helpers.ts";

/** With this many projects registered. Everything is stopped and removed after the tests. */
export async function realHome(projects: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "portmates background ")));
  process.env.PORTMATES_HOME = join(root, "home");
  const unused: Checkout[] = [];
  for (let n = 1; n <= projects; n++) {
    const name = `project-${n}`;
    const dir = join(root, name);
    const publicPort = await freePort();
    await mkdir(dir);
    const config = { name, apps: { web: { port: publicPort } } };
    await writeFile(join(dir, "portmates.json"), JSON.stringify(config));
    const ports = [{ app: "web", publicPort, privatePort: await privateRangePort() }];
    unused.push({ name, dir, ports, run: null });
  }
  await mkdir(join(root, "home"), { mode: 0o700 });
  const state = { version: 1, checkouts: unused, defaultName: null };
  await writeFile(registryFile(), JSON.stringify(state));

  after(async () => {
    // Every run started the proxy, unless it was there already.
    const proxy = await until("the proxy", () => readStatus());
    process.kill(proxy.pid, "SIGTERM");
    await until("the proxy to end", () => !isAlive(proxy.pid));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  return { root, project: (t: TestContext) => project(t, unused.pop() as Checkout) };
}

const recorded = async (name: string): Promise<Checkout> => {
  const { checkouts } = await openRegistry().read();
  return checkouts.find((checkout) => checkout.name === name) as Checkout;
};

/** A registered project that hasn't run yet, with the numbers its output mentions. */
function project(t: TestContext, checkout: Checkout) {
  const { name, dir } = checkout;
  const { publicPort = 0, privatePort = 0 } = checkout.ports[0] ?? {};
  t.after(async () => stopProject(await recorded(name)));
  const starting = (...command: string[]): StartCommand => ({ command, cwd: dir });
  const server = starting("node", fixture("server.cjs"), String(publicPort), "server");
  return {
    name,
    dir,
    checkout,
    publicPort,
    privatePort,
    starting,
    server,
    /** The server, with these scripts beside it. */
    beside: (extras: Record<string, string>): StartCommand & { extras: Extra[] } => ({
      ...server,
      extras: Object.entries(extras).map(([name, script]) => ({
        name,
        command: ["node", "-e", script],
      })),
    }),
    number: async (label: string) => {
      const pattern = new RegExp(`^${label} (\\d+)`, "m");
      const found = await until(label, async () => pattern.exec(await readOutput(name)));
      return Number(found[1]);
    },
    recorded: () => recorded(name),
    run: async () => (await recorded(name)).run,
    stop: async (how?: StopReason) => stopProject(await recorded(name), how),
  };
}
