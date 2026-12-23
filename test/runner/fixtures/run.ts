// Runs one project and reports to the test over IPC, leaving stdio to the project.
import { once } from "node:events";
import { openRegistry } from "../../../src/registry.ts";
import type { Checkout, Ending } from "../../../src/types.ts";
import { FakeRegistry } from "../helpers.ts";

const { cwd, command, runner, realRegistry, stopAtOnce, ...input } = JSON.parse(
  process.argv[2] as string,
);
const { runProject } = (await import(
  runner ?? "../../../src/runner.ts"
)) as typeof import("../../../src/runner.ts");

if (!process.send) console.log(`run ${process.pid}`);

const runs: Checkout["run"][] = [];
const elsewhere: number[][] = [];
let ending: Ending = {};
const registry = realRegistry
  ? openRegistry()
  : new FakeRegistry([structuredClone(input.checkout)]);
const checkout: Checkout = realRegistry ? await registry.ensure(cwd) : input.checkout;
const setRun = registry.setRun.bind(registry);
const tell = (message: object) =>
  process.send
    ? process.send({ ...message, runs, elsewhere, ending })
    : console.log(Object.entries(message).flat().join(" "));
const noteRun = registry.noteRun.bind(registry);
registry.noteRun = async (name, pid, noted) => {
  await noteRun(name, pid, noted);
  if (noted.elsewhere) elsewhere.push(noted.elsewhere);
  tell({});
};
registry.setRun = async (name, run, how = {}) => {
  await setRun(name, run, how);
  runs.push(run);
  ending = how;
  tell({});
  if (stopAtOnce && runs.length === 1) {
    const received = once(process, "SIGTERM");
    process.kill(process.pid, "SIGTERM");
    // Waiting for a signal alone doesn't keep a process alive.
    const alive = setInterval(() => {}, 1000);
    await received;
    clearInterval(alive);
  }
};

if (realRegistry) {
  const read = registry.read.bind(registry);
  // The test holds up the first look, at whether the project runs already.
  registry.read = async () => {
    registry.read = read;
    const state = await read();
    tell({ read: true });
    await once(process, "message");
    return state;
  };
}

try {
  tell({ code: await runProject({ registry, checkout, command, cwd }) });
} catch (error) {
  tell({ error: String(error) });
}
process.disconnect?.();
