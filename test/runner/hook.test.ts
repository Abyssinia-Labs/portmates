import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { fixture, folder, freePort } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../../src/hook/port-hook.cjs", import.meta.url));

/** Runs a fixture with the hook loaded; it prints one JSON value. */
async function hooked(name: string, args: (string | number)[], ports: string | undefined) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: `--require "${HOOK}"`,
    PORTMATES_PORTS: ports,
  };
  if (ports === undefined) delete env.PORTMATES_PORTS;
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    [fixture(name), ...args.map(String)],
    { env },
  );
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

test("moves every form of listen to the private port on 127.0.0.1", async (t) => {
  const [publicPort, privatePort, other] = [await freePort(), await freePort(), await freePort()];
  const socket = join(await folder(t), "s");
  const results = await hooked(
    "listen-forms.cjs",
    [publicPort, other, socket, privatePort],
    `${publicPort}:${privatePort}`,
  );
  const { untouched, private: direct, reused, ...moved } = results;
  assert.ok(Object.keys(moved).length >= 15);
  for (const [form, result] of Object.entries(moved)) {
    const reported = publicPort;
    const expected = { address: "127.0.0.1", port: privatePort, reported, called: true };
    assert.deepEqual(result, expected, form);
  }
  // Asked for by its own number, a private port is the one reported.
  for (const [form, result] of Object.entries(direct)) {
    const reported = privatePort;
    const expected = { address: "127.0.0.1", port: privatePort, reported, called: true };
    assert.deepEqual(result, expected, `private, ${form}`);
  }
  // A refused second listen changes nothing; after closing, the next one counts.
  assert.deepEqual(reused, [publicPort, publicPort, null, other]);
  assert.deepEqual(untouched, {
    "another port": { address: "::", port: other },
    "another port and host": { address: "127.0.0.1", port: other },
    "port 0 is not the public port": true,
    "socket path": socket,
    "socket path in options": socket,
    "bad port": "ERR_SOCKET_BAD_PORT",
    "caller's options": { port: publicPort, host: "::", ipv6Only: true },
  });
});

test("sends the project's own connections to the private port", async (t) => {
  const [publicPort, privatePort] = [await freePort(), await freePort()];
  // Whatever holds the public port (here, the test) must not be reached.
  const outsider = createServer((_, response) => response.end("outsider"));
  await new Promise<void>((resolve) => outsider.listen(publicPort, "127.0.0.1", resolve));
  t.after(() => outsider.close());
  const other = createServer((_, response) => response.end("other"));
  const otherPort = await freePort();
  await new Promise<void>((resolve) => other.listen(otherPort, "127.0.0.1", resolve));
  t.after(() => other.close());

  const socket = join(await folder(t), "s");
  const { untouched, ...moved } = await hooked(
    "connect-forms.mjs",
    [publicPort, otherPort, socket, privatePort],
    `${publicPort}:${privatePort}`,
  );
  assert.ok(Object.keys(moved).length >= 12);
  for (const [form, answer] of Object.entries(moved)) assert.equal(answer, "own", form);
  assert.deepEqual(untouched, {
    "another port": "other",
    "unix socket": "socket",
    "http over a unix socket": "socket",
    "another host": `looked up elsewhere.test, port ${publicPort}`,
    "Host header": `localhost:${publicPort}`,
  });
});

test("works in worker threads, child processes and cluster workers", async () => {
  const [publicPort, privatePort] = [await freePort(), await freePort()];
  const results = await hooked("nested.cjs", [publicPort], `${publicPort}:${privatePort}`);
  assert.deepEqual(results, { worker: privatePort, child: privatePort, cluster: privatePort });
});

test("changes nothing without PORTMATES_PORTS, or with a value it can't read", async () => {
  for (const ports of [undefined, "", "nonsense,3000,:,1:x"]) {
    const { native, keys } = await hooked("inspect.cjs", [], ports);
    assert.deepEqual({ native, keys }, { native: true, keys: [] });
  }
});

test("patches once when loaded from two places", async (t) => {
  const copy = join(await folder(t), "port-hook.cjs");
  await copyFile(HOOK, copy);
  // If both were active, the second mapping would send the first one's port on.
  const { native, same } = await hooked("inspect.cjs", [copy], "3000:42000");
  assert.deepEqual({ native, same }, { native: false, same: true });
});
