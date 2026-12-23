// The tests' own helper: two test files that get the same port fail now and then, elsewhere.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { fixture, freePort } from "./helpers.ts";

test("files that run at the same time never get the same port", async (t) => {
  const seed = String(1 + Math.floor(Math.random() * 1_000_000));
  const taken = await Promise.all(
    [1, 2, 3].map(async () => {
      const child = spawn(process.execPath, [fixture("take-ports.ts"), seed]);
      t.after(() => child.stdin.end());
      const [line] = await once(child.stdout, "data");
      return JSON.parse(String(line)) as number[];
    }),
  );
  assert.equal(new Set(taken.flat()).size, 15, JSON.stringify(taken));
});

test("a port that a program has on 127.0.0.1 only isn't free", async (t) => {
  const held = 20_000 + Math.floor(Math.random() * 10_000);
  const server = createServer().listen(held, "127.0.0.1");
  // When it can't listen there, somebody else has the port: just as well.
  await new Promise((resolve) => server.once("listening", resolve).once("error", resolve));
  t.after(() => server.close());
  const { random } = Math;
  const offers = [(held - 20_000 + 0.5) / 10_000];
  t.mock.method(Math, "random", () => offers.shift() ?? random());
  assert.notEqual(await freePort(), held);
  assert.equal(offers.length, 0);
});
