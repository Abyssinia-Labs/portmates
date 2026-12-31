// The dashboard in the real terminal it is started in, with pretended projects.
// Stopping, starting and the rest only change what the next read gives.
// Starting works, except for shop-compare-all-sizes-8bb141, and shop prints
// something all the time.
//   node test/dashboard/fixtures/app.ts [crash | reject | exit | slow | endless | failing]
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { runDashboard } from "../../../src/dashboard.ts";
import type { ProjectStatus, Status } from "../../../src/types.ts";

const how = process.argv[2];
const HOUR = 3_600_000;
const FAILS = "shop-compare-all-sizes-8bb141";
const started = Date.now();

const DEV = ["bun", "run", "dev"];

const running = (name: string, age: number, background = false): ProjectStatus => ({
  checkout: {
    name,
    dir: `${homedir()}/Projects/${name}`,
    ports: [{ app: "web", publicPort: 3000, privatePort: 42000 + name.length }],
    run: { pid: 100_000 + name.length, startedAt: started - age, background },
  },
  state: age < 60_000 ? "starting" : "ready",
  hasOutput: background,
});

/** Without an age it never ran, so how it starts is a guess. */
function stopped(name: string, age?: number): ProjectStatus {
  const { checkout } = running(name, 0);
  checkout.run = null;
  const start = { command: DEV, cwd: checkout.dir };
  if (age !== undefined) {
    checkout.lastRun = { ...start, startedAt: started - age, background: true, failed: false };
  }
  return {
    checkout,
    state: "stopped",
    start: { ...start, guessed: age === undefined, from: age === undefined ? "package" : "last" },
  };
}

const find = (name: string) => status.projects.find(({ checkout }) => checkout.name === name);

/** Bun's and Vite's usual first lines, and then something every 200 ms. */
function printed(name: string): string {
  const lines = [
    "$ bun --filter web dev",
    "\x1b[1mweb dev\x1b[0m $ vite dev --port 3000",
    "web dev:   \x1b[32mVITE\x1b[0m v8.3.7  ready in 1204 ms\x1b]0;a title\x07",
    ...(name === FAILS ? [`\x1b[31merror\x1b[0m: script "dev" exited with code 1`] : []),
  ];
  if (find(name)?.state === "ready") {
    for (let i = 0; i < (Date.now() - started) / 200; i += 1) {
      lines.push(
        `10%\r55%\rweb dev: \x1b[2J\x1b[36mGET\x1b[0m /${i} ${"日本 long ".repeat(i % 20)}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

const status: Status = {
  projects: [
    running("accounting", 2.23 * HOUR),
    running("shop", 0.64 * HOUR, true),
    running("shop-party-supplies-acec8e", 0.2 * HOUR),
    running("travel", 6000),
    stopped("gallery", 0.3 * HOUR),
    stopped(FAILS, 5 * HOUR),
    stopped("bakery"),
    ...["weather", "photos", "notes", "music"].map((name, i) => stopped(name, 30 * (i + 1) * HOUR)),
  ],
  ports: [
    { port: 3000, holder: { kind: "proxy" } },
    {
      port: 3001,
      holder: {
        kind: "program",
        name: "evil\x1b[31m\u202e日本",
        program: { pid: 999_999, command: "node\x07", dir: "/tmp/a\nb", startedAt: started - HOUR },
      },
    },
  ],
  plainLocalhost: [{ port: 3000, name: "accounting" }],
};

const code = await runDashboard({
  input: process.stdin,
  output: process.stdout,
  homeDir: homedir(),
  color: !process.env.NO_COLOR,
  async readStatus() {
    return structuredClone(status);
  },
  async openWindow(checkout) {
    if (how === "crash") setImmediate(() => JSON.parse("{crashed"));
    else if (how === "reject") void Promise.reject(new Error("crashed"));
    else if (how === "exit") process.exit(7);
    else await delay(300);
    if (checkout.name === "travel") throw new Error("Chrome isn't there.\nInstall it first.");
  },
  async stopProject({ name }) {
    await delay({ slow: 2500, endless: 600_000 }[how ?? ""] ?? 700);
    if (how === "failing") throw new Error(`${name} hasn't ended.\nTry again\x1b[2J.`);
    const found = find(name);
    if (found) Object.assign(found, stopped(name, Date.now() - started));
  },
  async startProject({ name }, { command, cwd }) {
    await delay({ slow: 2500, endless: 600_000 }[how ?? ""] ?? 1000);
    const found = find(name);
    if (!found) return;
    const startedAt = Date.now();
    const failed = name === FAILS;
    found.checkout.lastRun = { command, cwd, startedAt, background: true, failed };
    found.start = { command, cwd, guessed: false, from: "last" };
    found.hasOutput = true;
    if (failed) {
      found.state = "failed";
      const last = printed(name).trimEnd().split("\n").slice(-2).join("\n");
      throw new Error(`${name} ended right after it started. The last it printed:\n${last}`);
    }
    found.checkout.run = { pid: 200_000 + name.length, startedAt, background: true };
    found.state = "starting";
    setTimeout(() => {
      if (found.state === "starting") found.state = "ready";
    }, 3000).unref();
  },
  async restartProject() {
    await delay(700);
  },
  async readOutput({ name }) {
    return printed(name);
  },
  async stopProgram() {
    await delay(700);
    status.ports = status.ports.map(({ port }) => ({ port, holder: { kind: "proxy" } }));
  },
  async moveProject() {
    throw new Error("Nothing is ever offered here.");
  },
  async setKeepOn() {
    throw new Error("Nothing is ever offered here.");
  },
  async setAutostart({ name }, autostart) {
    const found = find(name);
    if (found && autostart) found.checkout.autostart = true;
    else delete found?.checkout.autostart;
    return [];
  },
  async setPort() {
    throw new Error("Nothing is ever offered here.");
  },
  async setDefault(name, ports) {
    status.plainLocalhost = name === null ? [] : ports.map((port) => ({ port, name }));
  },
  async forget({ name }) {
    status.projects = status.projects.filter(({ checkout }) => checkout.name !== name);
  },
  readInstall: async () => null,
  readScripts: async () =>
    ["dev", "dev:convex", "build"].map((name) => ({
      name,
      text: `bun --filter web ${name}`,
      command: ["bun", "run", name],
    })),
  async saveSetup({ name }, { extras }) {
    const chosen = extras.map((each) => ({ name: each, command: ["bun", "run", each] }));
    const found = find(name);
    if (found) found.checkout.setup = { extras: chosen };
    return [];
  },
  async resume() {
    throw new Error("Nothing is ever offered here.");
  },
  async previewCleanUp() {
    throw new Error("Nothing is ever offered here.");
  },
  async cleanUp() {
    throw new Error("Nothing is ever offered here.");
  },
  async stopAll(checkouts) {
    await delay(how === "endless" ? 600_000 : 700);
    for (const { name } of checkouts) {
      const found = find(name);
      if (found) Object.assign(found, stopped(name, Date.now() - started));
    }
  },
  async clear(checkouts) {
    const names = checkouts.map(({ name }) => name);
    status.projects = status.projects.filter(({ checkout }) => !names.includes(checkout.name));
  },
});
console.log(`code ${code}`);
// As src/cli.ts does it.
process.exitCode = code;
