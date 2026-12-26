import assert from "node:assert/strict";
import { test } from "node:test";
import { Tokens } from "../../src/proxy/tokens.ts";

const HOUR = 60 * 60_000;

test("a token is good once, for an hour, and for one thing", () => {
  let now = 1000;
  const tokens = new Tokens(() => now);
  const first = tokens.make("bakery");
  assert.equal(tokens.use(first, "salon"), false, "made for another project");
  assert.equal(tokens.use(first, "bakery"), true);
  assert.equal(tokens.use(first, "bakery"), false, "used");

  const second = tokens.make("bakery");
  now += HOUR - 1;
  assert.equal(tokens.use(second, "bakery"), true);
  const third = tokens.make("bakery");
  now += HOUR;
  assert.equal(tokens.use(third, "bakery"), false, "expired");
  assert.equal(tokens.use(second, "bakery"), false, "used, and expired by now");
});

test("a token that was changed or made up is refused", () => {
  const tokens = new Tokens();
  const token = tokens.make("bakery");
  const [until, nonce, signature] = token.split(".") as [string, string, string];
  for (const other of [
    "",
    "..",
    `${Number(until) + 1}.${nonce}.${signature}`,
    `${until}.x${nonce}.${signature}`,
    `${until}.${nonce}.`,
    `${until}.${nonce}.${signature}.more`,
    `${until}.${nonce}.${"é".repeat(43)}`,
    new Tokens().make("bakery"),
  ]) {
    assert.equal(tokens.use(other, "bakery"), false, other);
  }
  assert.equal(tokens.use(token, "bakery"), true, "none of that used it up");
});
