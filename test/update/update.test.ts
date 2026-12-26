import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { changesBetween } from "../../src/commands/update.ts";
import { fake } from "../cli/fakes.ts";
import { folder } from "../registry/helpers.ts";
import { CHANGELOG, makePackage, type Rule, registry, world } from "./helpers.ts";

const answer = (version: string, node = ">=22.18") =>
  JSON.stringify({ version, engines: { node } });

/** A copy that npm installed for a Node of its own, as with nvm. */
function withNpm(w: ReturnType<typeof world>, installed = "1.0.0", prefix = "node") {
  const dir = makePackage(join(w.root, prefix, "lib/node_modules/portmates"), installed);
  writeFileSync(join(folder(w.root, prefix, "bin"), "node"), "");
  const next = makePackage(join(w.root, "next"), "1.2.0");
  const install: Rule = { when: "install", copy: [next, dir] };
  const rules = (...others: Rule[]): Rule[] => [
    ...others,
    { when: "view", out: answer("1.2.0") },
    { when: "cache add" },
    install,
  ];
  return { dir, next, npm: `${prefix}/bin/npm`, prefix: join(w.root, prefix), rules };
}

/** A project that runs, as the registry has it. */
async function runningProject({ root, context, running }: ReturnType<typeof world>) {
  const { name } = await context.registry.ensure(folder(root, "shop"));
  running.add(name);
}

test("updates with the real npm, from a registry of the person's own", async (t) => {
  const w = world(t);
  const { url, state, close } = await registry(t, w.root, ["1.0.0", "1.2.0"]);
  const prefix = folder(w.root, "global");
  symlinkSync(join(dirname(process.execPath)), join(w.root, "programs"));
  writeFileSync(
    join(w.home, ".npmrc"),
    `registry=${url}\nprefix=${prefix}\ncache=${join(w.root, "cache")}\n`,
  );
  const npm = join(dirname(process.execPath), "npm");
  // Not in one step with this process, which is the registry.
  const install = ["install", "--global", "portmates@1.0.0"];
  await promisify(execFile)(npm, install, { cwd: "/", env: w.env });
  const dir = join(prefix, "lib/node_modules/portmates");
  const version = () =>
    execFileSync(join(prefix, "bin/portmates"), { env: w.env, encoding: "utf8" }).trim();
  assert.equal(version(), "1.0.0");
  await runningProject(w);

  assert.deepEqual(await w.update(dir), {
    code: 0,
    error: "",
    out: "Portmates 1.0.0 is the latest version.\n",
    err: "",
  });

  state.latest = "1.2.0";
  const before = statSync(dir).ino;
  assert.equal(
    (await w.update(dir, { check: true })).out,
    "Installed: 1.0.0\nLatest:    1.2.0\nInstall it with: portmates update\n",
  );

  // Listed, as in the minutes after a release. Nothing may be replaced for that.
  state.tarballs = false;
  const early = await w.update(dir);
  assert.match(early.error, /^Portmates 1\.2\.0 is listed, but can't be downloaded yet\./);
  assert.match(early.error, /Portmates 1\.0\.0 is still installed\.$/);
  assert.equal(statSync(dir).ino, before);
  state.tarballs = true;

  for (const nonsense of ["<html>Sign in to the wifi</html>", "{}", "null"]) {
    state.answer = nonsense;
    const { error } = await w.update(dir);
    assert.match(error, /^npm got no usable answer about the latest version.*Nothing was changed/s);
  }
  state.answer = null;

  const { code, out, err } = await w.update(dir);
  assert.deepEqual([code, err], [0, ""]);
  assert.match(out, /^Installed: 1\.0\.0\nLatest: {4}1\.2\.0\nUpdating with npm…\n/);
  assert.match(out, /Portmates 1\.2\.0 is installed, and it runs\./);
  assert.match(out, /1\.2\.0\n\n- A second thing\.\n\n1\.1\.0\n\n- A first thing,\n {2}in two/);
  assert.match(out, /projects keep running, now with the new version's proxy/);
  assert.doesNotMatch(out, /The first version|Not out yet|dashboard/);
  assert.equal(version(), "1.2.0");
  assert.equal(w.proxy(), "1.2.0");

  await close();
  assert.equal(
    (await w.update(dir)).error,
    "npm couldn't reach its package registry. Check your internet connection and try again.",
  );
});

test("downloads before it replaces, with the npm of the copy's own Node", async (t) => {
  const w = world(t);
  const { dir, npm, prefix, rules } = withNpm(w);
  const own = w.manager(npm, rules());
  // As when another version of Node is the current one.
  const other = w.manager("programs/npm", rules());
  assert.equal((await w.update(dir)).code, 0);
  assert.deepEqual(own.calls(), [
    "view portmates@latest version engines --json",
    "cache add portmates@1.2.0 --prefer-online",
    `install --global --prefix ${prefix} portmates@1.2.0`,
  ]);
  assert.deepEqual(other.calls(), []);
  // No project runs, so nobody needs a proxy.
  assert.equal(w.proxy(), null);
});

test("--check changes nothing", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w);
  const { calls } = w.manager(npm, rules());
  assert.equal((await w.update(dir, { check: true })).code, 0);
  assert.deepEqual(calls(), ["view portmates@latest version engines --json"]);
});

test("a copy that is newer than the latest release stays", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w, "1.3.0-beta.1");
  const { calls } = w.manager(npm, rules());
  for (const check of [true, false]) {
    const { code, out } = await w.update(dir, { check });
    assert.equal(code, 0);
    assert.equal(out, "Portmates 1.3.0-beta.1 is newer than the latest release, 1.2.0.\n");
  }
  assert.equal(calls().length, 2);
});

test("says what went wrong, and whether Portmates still runs", async (t) => {
  const w = world(t);
  const { dir, next, npm, rules } = withNpm(w);
  const errorWith = async (...others: Rule[]) => {
    w.manager(npm, rules(...others));
    return (await w.update(dir)).error;
  };

  assert.match(
    await errorWith({ when: "view", code: 1, err: "npm error code E404\nnpm error 404 Not Found" }),
    /registry that npm is set up for doesn't have Portmates/,
  );
  // This becomes part of a command.
  assert.match(
    await errorWith({ when: "view", out: JSON.stringify({ version: "1.2.0 --registry x" }) }),
    /no usable answer/,
  );
  assert.match(
    await errorWith({ when: "view", out: answer("1.2.0", ">=99") }),
    /Portmates 1\.2\.0 needs Node 99 or newer, and this is Node .* nothing was changed/,
  );
  assert.match(
    await errorWith({ when: "cache", code: 1, err: "npm error code ENOTFOUND" }),
    /^npm couldn't reach its package registry.*\nPortmates 1\.0\.0 is still installed\.$/,
  );
  const full =
    "npm error code ENOSPC\nnpm error no space left\nnpm error A complete log of this run is in x";
  assert.equal(
    await errorWith({ when: "install", code: 1, err: full }),
    "npm couldn't install Portmates 1.2.0. It said:\nnpm error code ENOSPC\nnpm error no space left\n" +
      "Portmates 1.0.0 is still installed.",
  );
  assert.match(
    await errorWith({ when: "install" }),
    /^npm reported no problem, but Portmates 1\.2\.0 doesn't run\.\nPortmates 1\.0\.0 is still/,
  );
  makePackage(next, "1.2.0", true);
  assert.match(
    await errorWith(),
    /doesn't run\.\nPortmates may be incomplete now\. Repair it with: .*npm install --global .*@1\.2\.0$/,
  );
});

test("without permission it changes nothing, and gives the command", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w);
  const { calls } = w.manager(npm, rules());
  chmodSync(dirname(dir), 0o555);
  const { error } = await w.update(dir).finally(() => chmodSync(dirname(dir), 0o755));
  assert.match(error, /^You aren't allowed to change .*node_modules, where .* nothing was changed/);
  assert.match(
    error,
    /\n {2}sudo .*\/node\/bin\/npm install --global --prefix .* portmates@1\.2\.0$/,
  );
  assert.equal(calls().length, 1);
});

test("a new proxy that doesn't start is only a warning", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w);
  w.manager(npm, rules());
  w.env.NO_PROXY_TODAY = "1";
  await runningProject(w);
  const { code, err } = await w.update(dir);
  assert.equal(code, 0);
  assert.match(err, /keep running, but the new version's proxy didn't start: no proxy today\n/);
});

test("a proxy that only waits for a press is replaced too, and nothing is started without one", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w);
  w.manager(npm, rules());
  w.env.NO_PROXY_TODAY = "1";
  w.context.proxyStatus = () => ({ pid: 700, ports: [3000] });
  assert.match(
    (await w.update(dir)).err,
    /^The new version's proxy didn't start: no proxy today\n/,
  );
  w.context.proxyStatus = () => null;
  makePackage(dir, "1.0.0");
  assert.equal((await w.update(dir)).err, "");
});

test("a source checkout, a link or an unknown copy stays, and one is told what to run", async (t) => {
  const w = world(t);
  const beside = w.manager("programs/npm", [
    { when: "view", out: answer("1.2.0") },
    { when: "prefix", out: join(w.root, "elsewhere") },
  ]);
  const node = join(folder(w.root, "programs"), "node");
  symlinkSync(process.execPath, node);
  // The temporary folder of `npx`, a project's own copy, and the global folder of Volta.
  for (const [path, message] of [
    ["code/portmates", /runs from a project folder.*npm install -g portmates@latest$/],
    ["_npx/1/node_modules/portmates", /isn't clear how.*nothing was changed.*npm install -g/],
    ["shop/node_modules/portmates", /isn't clear how/],
    [".volta/tools/portmates/lib/node_modules/portmates", /isn't clear how/],
  ] as const) {
    const dir = makePackage(join(w.root, path), "1.0.0");
    const { code, error, out } = await w.update(dir, { node });
    assert.deepEqual([code, out], [1, ""], path);
    assert.match(error, message);

    const check = await w.update(dir, { node, check: true });
    assert.equal(check.code, 0);
    assert.match(check.out, /^Installed: 1\.0\.0\nLatest: {4}1\.2\.0\n/);
    assert.match(check.out.trim(), message);
  }
  assert.ok(beside.calls().every((call) => /^(view|prefix) /.test(call)));
});

test("Bun updates its own global folder", async (t) => {
  const w = world(t);
  const dir = makePackage(join(w.root, "bun/install/global/node_modules/portmates"), "1.0.0");
  const next = makePackage(join(w.root, "next"), "1.2.0");
  const { calls } = w.manager("bun/bin/bun", [
    { when: "info", out: answer("1.2.0") },
    { when: "add", copy: [next, dir] },
  ]);
  const { code, out } = await w.update(dir);
  assert.equal(code, 0);
  assert.match(out, /Updating with Bun…\nPortmates 1\.2\.0 is installed/);
  assert.deepEqual(calls(), [
    "info portmates@latest --json",
    "add --global --no-cache portmates@1.2.0",
  ]);
  w.manager("bun/bin/bun", [
    { when: "info", code: 1, err: "ConnectionRefused: view request failed to send" },
  ]);
  assert.match((await w.update(dir)).error, /^Bun couldn't reach its package registry/);
});

test("Yarn 1 updates its own global folder, and later ones have none", async (t) => {
  const w = world(t);
  const global = join(w.root, ".config/yarn/global");
  const dir = makePackage(join(global, "node_modules/portmates"), "1.0.0");
  const next = makePackage(join(w.root, "next"), "1.2.0");
  assert.match((await w.update(dir)).error, /needs yarn for this, and can't find it/);

  const rules: Rule[] = [
    { when: "info", out: `{"type":"inspect","data":${answer("1.2.0")}}\n` },
    { when: "global", copy: [next, dir] },
  ];
  w.manager("programs/yarn", [{ when: "--version", out: "4.9.1\n" }, ...rules]);
  assert.match((await w.update(dir)).error, /installed with Yarn 1, but .* is Yarn 4\.9\.1/);

  const { calls } = w.manager("programs/yarn", [{ when: "--version", out: "1.22.22\n" }, ...rules]);
  assert.equal((await w.update(dir)).code, 0);
  assert.deepEqual(calls().slice(-2), [
    "info portmates --json",
    `global add portmates@1.2.0 --global-folder ${global}`,
  ]);
});

test("pnpm gives the new version another folder", async (t) => {
  const w = world(t);
  const global = folder(w.root, "pnpm/global/v11");
  const inStore = (version: string) =>
    join(w.root, "pnpm/store/v11/links/@/portmates", version, "0a1b/node_modules/portmates");
  const old = makePackage(inStore("1.0.0"), "1.0.0");
  const next = makePackage(join(w.root, "next"), "1.2.0");
  const link = join(global, "1/node_modules/portmates");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(old, link);
  const list = (path: string) =>
    JSON.stringify([{ path: global, dependencies: { portmates: { path } } }]);
  const later = join(global, "2/node_modules/portmates");
  mkdirSync(dirname(later), { recursive: true });
  symlinkSync(inStore("1.2.0"), later);

  const rules: Rule[] = [
    { when: "view", out: answer("1.2.0") },
    { when: "store add" },
    { when: "add", copy: [next, inStore("1.2.0")] },
  ];
  const { calls } = w.manager("programs/pnpm", [{ when: "list", out: list(link) }, ...rules]);
  // Here pnpm goes on saying that the old one is installed, so that is what counts.
  assert.match((await w.update(old)).error, /pnpm reported no problem, but .* 1\.0\.0 is still/s);
  assert.deepEqual(calls().slice(1, 4), [
    "view portmates@latest version engines --json",
    "store add portmates@1.2.0",
    "add --global portmates@1.2.0",
  ]);

  // As it really is: what it lists changes with what it adds.
  const pnpm = join(w.root, "programs/pnpm");
  w.manager("programs/real-pnpm", [{ when: "list", out: list(link) }, ...rules]);
  const after = JSON.stringify([{ when: "list", out: list(later) }, ...rules]);
  writeFileSync(join(w.root, "after.json"), after);
  const real = join(w.root, "programs/real-pnpm");
  writeFileSync(
    pnpm,
    `#!/bin/sh\n"${real}" "$@" && { [ "$1" != add ] || mv "${w.root}/after.json" "${real}.json"; }\n`,
  );
  const { code, out, error } = await w.update(old);
  assert.equal(error, "");
  assert.equal(code, 0);
  assert.match(out, /Portmates 1\.2\.0 is installed, and it runs/);
  assert.match(out, /If the dashboard is open somewhere, open it again/);

  // A copy in the same store that belongs to a project, or to another pnpm.
  const other = makePackage(inStore("0.9.0"), "0.9.0");
  assert.match((await w.update(other)).error, /isn't clear how/);
});

test("brings the agent instructions up to date, unless somebody changed them", async (t) => {
  const w = world(t);
  const { dir, npm, rules } = withNpm(w);
  w.manager(npm, rules());
  folder(w.home, ".claude");
  folder(w.home, ".codex");
  const file = (tool: string) => join(w.home, tool, "skills/portmates-dev-server/SKILL.md");
  const [claude, codex] = [file(".claude"), file(".agents")];
  const { refreshSkill, skill } = await import("../../src/commands/skill.ts");
  // As an earlier version wrote them.
  assert.equal(await skill(w.context, "install", true), 0);
  const edited = `${readFileSync(codex, "utf8")}Mine.\n`;
  writeFileSync(codex, edited);

  const { code, out, err } = await w.update(dir);
  assert.equal(code, 0);
  assert.match(out, /^Updated the agent instructions for Claude Code: ~\/\.claude\/skills/m);
  assert.match(readFileSync(claude, "utf8"), /^Instructions of 1\.2\.0\n/);
  assert.match(
    err,
    /^The agent instructions for Codex weren't updated: ~\/\.agents\/.* was changed since\. Move it away, then run `portmates skill install`\.\n$/,
  );
  assert.equal(readFileSync(codex, "utf8"), edited);

  // Up to date already, and nowhere installed anew.
  renameSync(codex, join(w.home, "moved"));
  const again = await w.update(dir);
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.equal(again.out, "Portmates 1.2.0 is the latest version.\n");
  assert.throws(() => statSync(codex));

  // No tool that takes instructions is no problem either.
  const { context } = fake(w.root, { homeDir: folder(w.root, "nobody") });
  await refreshSkill(context, join(dir, "skill/SKILL.md"));
});

test("what changed is what lies between the two versions", () => {
  assert.equal(changesBetween(CHANGELOG, "1.1.0", "1.2.0"), "1.2.0\n\n- A second thing.");
  assert.match(changesBetween(CHANGELOG, "0.9.0", "1.1.0"), /^1\.1\.0\n.*\n\n1\.0\.0\n/s);
  assert.equal(changesBetween("", "1.0.0", "1.1.0"), "");
  assert.equal(changesBetween("## 1.1.0\n\n\x1b[2JHello", "1.0.0", "1.1.0"), "1.1.0\n\n?[2JHello");
});
