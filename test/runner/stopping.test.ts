import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, folder, isAlive, mapping, run, until } from "./helpers.ts";

const SERVER = fixture("server.cjs");

for (const detached of [true, false]) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const group = detached ? "its own process group" : "a shared process group";
    test(`${signal} ends the whole tree, in ${group}`, async (t) => {
      const port = await mapping();
      // The shell in parentheses exits at once and leaves its server an orphan.
      const node = `node "${SERVER}"`;
      const project = run(t, {
        cwd: await folder(t),
        ports: [port],
        command: ["sh", "-c", `(${node} 0 orphan &); ${node} ${port.publicPort} direct; true`],
        detached,
      });
      const pids = [await project.number("direct"), await project.number("orphan")];
      assert.ok(pids.every(isAlive));
      project.child.kill(signal);
      await project.result;
      assert.deepEqual(pids.filter(isAlive), []);
      assert.equal(project.runs.at(-1), null);
    });
  }
}

test("ends what a finished command left in the background", async (t) => {
  const project = run(t, {
    cwd: await folder(t),
    ports: [await mapping()],
    // Exits, without stopping the server, once there is something to read.
    command: ["sh", "-c", `node "${SERVER}" 0 left & read line; exit 3`],
  });
  const pid = await project.number("left");
  project.child.stdin?.write("go\n");
  assert.equal((await project.result).code, 3);
  assert.ok(!isAlive(pid));
});

test("another Ctrl-C hurries a project that won't stop", async (t) => {
  const script = `
    for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => console.log(name));
    setInterval(() => {}, 1000); console.log("stubborn " + process.pid);`;
  const project = run(t, {
    cwd: await folder(t),
    ports: [await mapping()],
    command: ["node", "-e", script],
  });
  const pid = await project.number("stubborn");
  project.child.kill("SIGINT");
  await until("the first signal", () => project.stdout.includes("SIGINT"));
  project.child.kill("SIGINT");
  await until("the second signal", () => project.stdout.includes("SIGTERM"));
  project.child.kill("SIGINT");
  assert.equal((await project.result).code, 137);
  assert.ok(!isAlive(pid));
});
