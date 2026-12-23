import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { findListeners } from "../../src/listeners.ts";
import { freePort } from "./helpers.ts";

test("tells 127.0.0.1, ::1 and every interface apart", async (t) => {
  const listen = async (port: number, host?: string) => {
    const server = createServer().listen(port, host);
    t.after(() => server.close());
    await once(server, "listening");
  };
  const [loopback, everywhere, unused] = [await freePort(), await freePort(), await freePort()];
  await listen(loopback, "127.0.0.1");
  await listen(loopback, "::1");
  await listen(everywhere);

  const found = await findListeners([loopback, everywhere, unused]);
  assert.deepEqual(
    found.map(({ port, address, pid }) => ({ port, address, pid })),
    [
      { port: loopback, address: "127.0.0.1", pid: process.pid },
      { port: loopback, address: "::1", pid: process.pid },
      { port: everywhere, address: "*", pid: process.pid },
    ],
  );
  assert.ok(found.every(({ command }) => command.startsWith("node")));
});

test("gives an empty list when nothing listens", async () => {
  assert.deepEqual(await findListeners([await freePort()]), []);
  assert.deepEqual(await findListeners([]), []);
});
