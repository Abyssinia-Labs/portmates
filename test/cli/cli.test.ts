import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { parents } from "../../src/commands/system.ts";
import { openRegistry } from "../../src/registry.ts";
import { folder, tempFolder } from "../registry/helpers.ts";

const CLI = join(import.meta.dirname, "../../src/cli.ts");

/** Runs the real program. Its output is piped, so it is the plain kind. */
function portmates(cwd: string, ...args: string[]) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { cwd }, (_error, out, err) =>
      resolve({ code: child.exitCode ?? -1, out, err }),
    );
  });
}

test("the program itself: version, list, use and errors", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  await openRegistry().ensure(dir);
  const { version } = JSON.parse(
    readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"),
  );
  const [bare, shown, listed, unknown, used, forgotten] = await Promise.all([
    portmates(root),
    portmates(root, "--version"),
    portmates(root, "list"),
    portmates(root, "nope"),
    portmates(root, "use", "nope"),
    portmates(root, "forget", "shop"),
  ]);
  assert.equal(bare.code, 2, "without a terminal there is no dashboard");
  assert.match(bare.err, /^Portmates runs many projects/);
  assert.deepEqual(shown, { code: 0, out: `${version}\n`, err: "" });
  assert.deepEqual(listed, {
    code: 0,
    out: `shop\tstopped\thttp://shop.localhost:3000\t${dir}\n`,
    err: "",
  });
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /^There is no command "nope"/);
  assert.equal(used.code, 1);
  assert.match(used.err, /^There is no project called "nope"\. There is shop\./);
  assert.equal(forgotten.code, 1);
  assert.match(forgotten.err, /Add --yes/);
});

test("a deleted current folder is explained, and list still works there", async (t) => {
  const root = tempFolder(t);
  const gone = folder(root, "gone");
  const inGone = (command: string) =>
    new Promise<{ code: number | null; err: string }>((resolve) => {
      const child = execFile(
        "/bin/sh",
        [
          "-c",
          `rmdir "$1" 2>/dev/null; exec "$2" "$3" ${command}`,
          "sh",
          gone,
          process.execPath,
          CLI,
        ],
        { cwd: gone },
        (_error, _out, err) => resolve({ code: child.exitCode, err }),
      );
    });
  const opened = await inGone("open");
  assert.equal(opened.code, 1);
  assert.match(opened.err, /The current folder no longer exists/);
  folder(root, "gone");
  assert.equal((await inGone("list")).code, 0);
});

/** Runs `forget shop` in a real terminal, made by macOS' own `expect`, and sends `answer`. */
async function forgetInTerminal(t: TestContext, answer: string) {
  const root = tempFolder(t);
  const registry = openRegistry();
  await registry.ensure(folder(root, "shop"));
  const steps = [
    "set timeout 20",
    `spawn -noecho {${process.execPath}} {${CLI}} forget shop`,
    "expect {\\[y/N\\] } {} timeout { exit 98 }",
    `send "${answer}"`,
    "expect eof",
    "exit [lindex [wait] 3]",
  ].join("\n");
  const child = spawn("/usr/bin/expect", ["-c", steps], { cwd: root });
  t.after(() => child.kill("SIGKILL"));
  let out = "";
  child.stdout.on("data", (data) => {
    out += data;
  });
  const [code] = await once(child, "close");
  return { code, out, left: (await registry.read()).checkouts.length };
}

test("forget asks in a terminal: no, Enter and Ctrl-C change nothing", async (t) => {
  for (const answer of ["n\\r", "\\r", "\\003", "\\004"]) {
    const { code, out, left } = await forgetInTerminal(t, answer);
    assert.equal(code, 1, `${answer}: ${out}`);
    assert.match(out, /Forget shop\?.*Nothing was changed/s);
    assert.equal(left, 1);
  }
});

test("doctor says what is wrong with PORTMATES_CHROME", async (t) => {
  const root = tempFolder(t);
  const before = process.env.PORTMATES_CHROME;
  t.after(() => {
    if (before === undefined) delete process.env.PORTMATES_CHROME;
    else process.env.PORTMATES_CHROME = before;
  });
  // With a project of its own, doctor looks at that port and not at 3000.
  const dir = folder(root, "shop");
  writeFileSync(join(dir, "portmates.json"), '{ "apps": { "web": { "port": 47123 } } }');
  await openRegistry().ensure(dir);

  const chrome = join(root, "chrome");
  writeFileSync(chrome, "");
  process.env.PORTMATES_CHROME = chrome;
  const wrong = await portmates(root, "doctor");
  assert.equal(wrong.code, 1);
  assert.ok(wrong.out.includes(`PORTMATES_CHROME points to ${chrome}, which is not`), wrong.out);
  assert.doesNotMatch(wrong.out, /not found/);

  chmodSync(chrome, 0o755);
  assert.doesNotMatch((await portmates(root, "doctor")).out, /PORTMATES_CHROME/);
});

test("parents knows this process's own parent", async () => {
  assert.equal((await parents()).get(process.pid), process.ppid);
});
