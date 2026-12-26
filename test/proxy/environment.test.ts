import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { isThere, terminalEnvironment } from "../../src/proxy/environment.ts";
import { until } from "./helpers.ts";

function folder(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "portmates env-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = process.env.PORTMATES_HOME;
  process.env.PORTMATES_HOME = join(dir, "home");
  t.after(() => {
    if (before === undefined) delete process.env.PORTMATES_HOME;
    else process.env.PORTMATES_HOME = before;
  });
  return dir;
}

/** Stands in for the person's shell: what its startup files do, and then the command it was given. */
function shell(dir: string, startup: string): string {
  const file = join(dir, "shell");
  writeFileSync(
    file,
    `#!/bin/sh\necho "$@" > "${dir}/args"\n${startup}\nwhile [ "$1" != -c ]; do shift; done\n` +
      `eval "$2"\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

test("it is what the person's shell sets up in the project's folder", async (t) => {
  const dir = folder(t);
  const asked = shell(
    dir,
    `echo "Welcome! PATH=/wrong"
export PATH="/opt/version manager/bin:$PATH" LINES_IN_IT="a
b=c" WHERE="$PWD"
[ -z "\${SECRET_OF_THE_PROXY-}" ] || export LEAKED=1`,
  );
  process.env.SECRET_OF_THE_PROXY = "x";
  t.after(() => delete process.env.SECRET_OF_THE_PROXY);
  const project = join(dir, "shop");
  mkdirSync(project);
  const env = await terminalEnvironment(project, { shell: asked });
  const path = env.PATH?.split(delimiter) ?? [];
  assert.equal(path[0], "/opt/version manager/bin");
  assert.equal(path.at(-1), dirname(process.execPath), "npm is beside this Node");
  assert.equal(env.LINES_IN_IT, "a\nb=c");
  assert.equal(env.WHERE, project);
  assert.equal(env.SHELL, asked);
  assert.equal(env.HOME, process.env.HOME);
  assert.equal(env.PORTMATES_HOME, join(dir, "home"));
  assert.ok(env.TMPDIR, "macOS gives a terminal one");
  for (const name of ["LEAKED", "PORTMATES_SAY", "PORTMATES_MARK", "PWD", "OLDPWD", "SHLVL"]) {
    assert.equal(env[name], undefined, name);
  }
  assert.match(readFileSync(join(dir, "args"), "utf8"), /^-l -i -c /);
});

test("a shell that says nothing, or hangs, leaves the proxy's own", async (t) => {
  const dir = folder(t);
  for (const [startup, patienceMs] of [
    ["exit 1", 30_000],
    [`echo $$ > "${dir}/pid"; sleep 60`, 300],
  ] as const) {
    const env = await terminalEnvironment(dir, { shell: shell(dir, startup), patienceMs });
    assert.ok(env.PATH?.startsWith(process.env.PATH as string));
    assert.equal(env.PORTMATES_HOME, join(dir, "home"));
  }
  if (!existsSync(join(dir, "pid"))) return;
  const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  await until("the shell that hung was ended", () => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  });
});

test("something that a startup file leaves running doesn't hold it up", async (t) => {
  const dir = folder(t);
  const asked = shell(dir, `sleep 20 & echo $! > "${dir}/pid"; export FOUND=yes`);
  const env = await terminalEnvironment(dir, { shell: asked });
  assert.equal(env.FOUND, "yes");
  process.kill(Number(readFileSync(join(dir, "pid"), "utf8")));
});

test("finds a program on that PATH, or beside the project", async (t) => {
  const dir = folder(t);
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "bin/folder"));
  writeFileSync(join(dir, "bin/tool"), "", { mode: 0o755 });
  writeFileSync(join(dir, "bin/text"), "", { mode: 0o644 });
  const env = { PATH: `/nowhere${delimiter}${join(dir, "bin")}` };
  assert.equal(await isThere("tool", dir, env), true);
  assert.equal(await isThere("./bin/tool", dir, {}), true);
  assert.equal(await isThere(join(dir, "bin/tool"), "/", {}), true);
  for (const name of ["text", "folder", "other"]) {
    assert.equal(await isThere(name, dir, env), false, name);
  }
  assert.equal(await isThere("tool", dir, {}), false);
});
