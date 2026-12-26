import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { type Build, isNewer, readBuild } from "../../src/proxy/build.ts";
import { root } from "./copies.ts";

const build = (version: string, hash = "a", changedAt = 1): Build => ({ version, hash, changedAt });

test("versions decide which build is newer, whatever the files say", () => {
  const ascending = [
    "0.0.0",
    "0.9.10",
    "0.10.0",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
  ];
  for (const [i, one] of ascending.entries()) {
    for (const [j, other] of ascending.entries()) {
      if (i === j) continue;
      const [ours, running] = [build(one, "a", 100 - i), build(other, "b", 100 - j)];
      assert.equal(isNewer(ours, running), i > j, `${one} against ${other}`);
    }
  }
});

test("of one version, the build written last is newer, and never both", () => {
  const [old, recent] = [build("0.0.0", "a", 1), build("0.0.0", "b", 2)];
  assert.equal(isNewer(recent, old), true);
  assert.equal(isNewer(old, recent), false);
  // The same build, installed twice.
  assert.equal(isNewer(build("0.0.0", "a", 9), old), false);
  // Some package managers give every file the same time. Then the running one stays.
  assert.equal(isNewer(build("0.0.0", "c", 1), old), false);
  assert.equal(isNewer(old, build("0.0.0", "c", 1)), false);
});

test("a proxy from before builds were kept is older, unless its version is later", () => {
  assert.equal(isNewer(build("0.0.0"), {}), true);
  assert.equal(isNewer(build("0.0.0"), { version: "0.0.0" }), true);
  assert.equal(isNewer(build("0.0.0"), { version: "0.1.0" }), false);
  assert.equal(isNewer(build("what?"), {}), false);
});

test("every copy of a build is the same build, and any change makes another", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "portmates build-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ["src", "package.json"]) {
    cpSync(join(root, file), join(dir, file), { recursive: true });
  }
  const copy = await import(pathToFileURL(join(dir, "src/proxy/build.ts")).href);
  const here = readBuild();
  assert.equal(copy.readBuild().hash, here.hash);
  assert.equal(copy.readBuild().version, here.version);

  const hook = join(dir, "src/hook/port-hook.cjs");
  appendFileSync(hook, "// Changed.\n");
  // A whole second: Node 22 writes about half of all other times 1 ms too early.
  const later = new Date(Math.ceil(Date.now() / 1000) * 1000 + 60_000);
  utimesSync(hook, later, later);
  assert.notEqual(copy.readBuild().hash, here.hash);
  assert.equal(copy.readBuild().changedAt, later.getTime());
});
