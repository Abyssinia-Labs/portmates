// The package as somebody else gets it: packed, installed and used, without the network.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RegistryState } from "../../src/types.ts";
import { freePort, isAlive, until } from "../runner/helpers.ts";

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));

type Cleanup = (undo: () => unknown) => void;

/** `t.after` goes in the order it was asked; undoing has to go the other way round. */
function cleanup(t: TestContext): Cleanup {
  const undos: (() => unknown)[] = [];
  t.after(async () => {
    for (const undo of undos.reverse()) await undo();
  });
  return (undo) => undos.push(undo);
}

interface Result {
  code: number;
  out: string;
  err: string;
}

function run(cwd: string, env: NodeJS.ProcessEnv, program: string, ...args: string[]) {
  return new Promise<Result>((resolve) => {
    const child = execFile(program, args, { cwd, env }, (_error, out, err) =>
      resolve({ code: child.exitCode ?? -1, out, err }),
    );
  });
}

/**
 * Packs a copy of the repository, because packing builds: in the repository itself
 * that would take `dist` away from a `portmates` that is linked to it and in use.
 */
async function install(later: Cleanup) {
  // A space, since a home folder can have one.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "portmates release ")));
  later(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const copy = join(root, "copy");
  mkdirSync(copy);
  const { files } = JSON.parse(readFileSync(join(REPOSITORY, "package.json"), "utf8")) as {
    files: string[];
  };
  const sources = ["package.json", "README.md", "src", "tsconfig.json", "tsconfig.build.json"];
  for (const path of [...sources, ...files.filter((path) => path !== "dist")]) {
    cpSync(join(REPOSITORY, path), join(copy, path), { recursive: true });
  }
  symlinkSync(join(REPOSITORY, "node_modules"), join(copy, "node_modules"));

  // Nothing of the person's own: no npm settings, cache or global folder.
  const home = join(root, "home");
  mkdirSync(home);
  const env: NodeJS.ProcessEnv = {
    // This Node goes first, also for npm and for the installed program's `env node`.
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
    HOME: home,
    TMPDIR: process.env.TMPDIR,
    PORTMATES_HOME: join(root, "portmates home"),
    npm_config_cache: join(root, "cache"),
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
  const packed = await run(copy, env, "npm", "pack", "--json", "--pack-destination", root);
  assert.equal(packed.code, 0, packed.err);
  // Installing makes it so anyway, but a checkout linked with `npm link` runs this file itself.
  assert.ok(statSync(join(copy, "dist", "cli.js")).mode & 0o100, "a build leaves it runnable");
  // The build's own output can come first.
  const [tarball] = JSON.parse(packed.out.slice(packed.out.search(/^\[/m))) as {
    filename: string;
    files: { path: string }[];
  }[];
  assert.ok(tarball);

  const prefix = join(root, "prefix");
  const file = join(root, tarball.filename);
  const installed = await run(root, env, "npm", "install", "--global", "--prefix", prefix, file);
  assert.equal(installed.code, 0, installed.err);
  const program = join(prefix, "bin", "portmates");
  return {
    root,
    env,
    contents: tarball.files.map(({ path }) => path),
    folder: join(prefix, "lib", "node_modules", "portmates"),
    portmates: (cwd: string, ...args: string[]) => run(cwd, env, program, ...args),
  };
}

/**
 * A private port for this test alone, also when several copies of the suite run. Other tests
 * and real projects begin lower. The lock is macOS's O_EXLOCK, which ends with the process.
 */
function reservePrivatePort(later: Cleanup): number {
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | 0x20;
  for (let port = 42_999; port >= 42_900; port--) {
    try {
      const lock = openSync(join(tmpdir(), `portmates-release-${port}.lock`), flags, 0o600);
      later(() => closeSync(lock));
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
  }
  throw new Error("Every private port for this test is in use");
}

/** A project that only knows its usual port, registered with ports that no other test has. */
async function project(root: string, home: string, privatePort: number) {
  const port = await freePort();
  const dir = join(root, "shop");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "server.js"),
    `require("node:http").createServer((_, res) => res.end("from the shop")).listen(${port});\n`,
  );
  writeFileSync(join(dir, "portmates.json"), JSON.stringify({ apps: { web: { port } } }));
  const ports = [{ app: "web", publicPort: port, privatePort }];
  const checkouts = [{ name: "shop", dir, ports, run: null }];
  const state: RegistryState = { version: 1, checkouts, defaultName: null };
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, "registry.json"), JSON.stringify(state));
  return { dir, port };
}

/** As a browser asks for it: `.localhost` names lead to this Mac without a lookup. */
function get(port: number, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${host}:${port}` };
    const req = request({ host: "127.0.0.1", port, headers, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve(body));
    });
    req.on("error", reject).end();
  });
}

/** The proxy goes on for a few minutes by itself, which the test doesn't wait for. */
async function endProxy(home: string): Promise<void> {
  const lock = join(home, "proxy.lock");
  const status = existsSync(lock) ? readFileSync(lock, "utf8") : "";
  if (status === "") return;
  const { pid } = JSON.parse(status) as { pid: number };
  process.kill(pid, "SIGTERM");
  await until("the proxy to end", () => !isAlive(pid));
}

test("the package installs, and starts, serves and stops a project", async (t) => {
  const later = cleanup(t);
  const privatePort = reservePrivatePort(later);
  const { root, env, contents, folder, portmates } = await install(later);
  const home = env.PORTMATES_HOME as string;

  // What it needs, and nothing that is only for working on it.
  for (const path of ["README.md", "CHANGELOG.md", "skill/SKILL.md", "dist/hook/port-hook.cjs"]) {
    assert.ok(contents.includes(path), `${path} is missing`);
  }
  const others = contents.filter(
    (path) =>
      !/^(dist\/.+\.c?js|skill\/SKILL\.md|(README|CHANGELOG|LICENSE)(\.md)?|package\.json)$/.test(
        path,
      ),
  );
  assert.deepEqual(others, []);
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  assert.equal(manifest.dependencies, undefined);
  assert.ok(statSync(join(folder, "dist", "cli.js")).mode & 0o100, "it can be run");

  const [help, version, skill] = await Promise.all([
    portmates(root, "--help"),
    portmates(root, "--version"),
    portmates(root, "skill"),
  ]);
  assert.deepEqual([help.code, help.err], [0, ""]);
  assert.match(help.out, /^Usage: portmates \[command\]$/m);
  const readme = readFileSync(join(folder, "README.md"), "utf8");
  const commands = [...help.out.matchAll(/^ {2}([a-z]\S*(?: \S+)*) {2,}/gm)].map(
    ([, usage]) => usage,
  );
  assert.ok(commands.length >= 10);
  for (const usage of commands) {
    assert.ok(readme.includes(`| \`portmates ${usage}\``), `README.md has no row for "${usage}"`);
  }
  assert.deepEqual(version, { code: 0, out: `${manifest.version}\n`, err: "" });
  assert.match(skill.out, /^---\nname: portmates-dev-server\n/);

  // The build has to say it too, before it loads what an older Node can't.
  const pretend = join(root, "pretend.cjs");
  const older = '{ value: { ...process.versions, node: "18.20.4" } }';
  writeFileSync(pretend, `Object.defineProperty(process, "versions", ${older});\n`);
  const cli = join(folder, "dist", "cli.js");
  const refused = await run(root, env, process.execPath, "--require", pretend, cli, "list");
  assert.deepEqual([refused.code, refused.out], [1, ""]);
  assert.match(refused.err, /^Portmates needs Node [\d.]+ or newer, and this is Node 18\.20\.4 /);

  const { dir, port } = await project(root, home, privatePort);
  later(async () => {
    await portmates(dir, "stop");
    await endProxy(home);
  });
  const started = await portmates(dir, "start", "--wait", "--", "node", "server.js");
  assert.equal(started.code, 0, started.err);
  assert.match(started.out, new RegExp(`^shop is ready at http://shop\\.localhost:${port}$`, "m"));
  assert.equal(await get(port, "shop.localhost"), "from the shop");

  const stopped = await portmates(dir, "stop");
  assert.deepEqual(stopped, { code: 0, out: "Stopped shop.\n", err: "" });
  assert.match((await portmates(dir, "list")).out, /^shop\tstopped\t/);
});
