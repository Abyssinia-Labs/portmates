import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isOlder, nodeProblem } from "../../src/node-version.ts";
import { tempFolder } from "../registry/helpers.ts";

const SRC = join(import.meta.dirname, "../../src");

test("versions are compared by number", () => {
  for (const [version, than, older] of [
    ["18.20.4", "22.18", true],
    ["22.9.0", "22.18", true],
    ["22.17.9", "22.18", true],
    ["22.18.0", "22.18", false],
    ["22.18.1", "22.18.2", true],
    ["23.0.0-nightly", "22.18", false],
    ["100.0.0", "22.18", false],
  ] as const) {
    assert.equal(isOlder(version, than), older, `${version} and ${than}`);
  }
  assert.equal(nodeProblem(), null, "this one runs the tests");
});

test("an older Node is told which one is needed, before anything else is loaded", async (t) => {
  // What makes this Node say that it is an older one, and fail on everything an older one could.
  const pretend = join(tempFolder(t), "pretend.cjs");
  writeFileSync(
    pretend,
    `const versions = { ...process.versions, node: "18.20.4" };
    Object.defineProperty(process, "versions", { value: versions });
    require("node:module").registerHooks({
      resolve(name, context, next) {
        const found = next(name, context);
        if (/^node:fs$|\\/(cli|node-version)\\.ts$/.test(found.url)) return found;
        throw new SyntaxError("This Node can't load " + found.url);
      },
    });`,
  );
  const { code, out, err } = await new Promise<{ code: unknown; out: string; err: string }>(
    (resolve) => {
      const args = ["--require", pretend, join(SRC, "cli.ts"), "list"];
      const child = execFile(process.execPath, args, (_error, out, err) =>
        resolve({ code: child.exitCode, out, err }),
      );
    },
  );
  const { engines } = JSON.parse(readFileSync(join(SRC, "../package.json"), "utf8"));
  const needed = engines.node.replace(">=", "");
  assert.deepEqual([code, out], [1, ""]);
  assert.ok(
    err.startsWith(
      `Portmates needs Node ${needed} or newer, and this is Node 18.20.4 (${process.execPath}).\n`,
    ),
    err,
  );
  assert.equal(err.trimEnd().split("\n").length, 2, "and nothing cryptic after it");
});
