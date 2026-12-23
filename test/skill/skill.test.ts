import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Context, UsageError } from "../../src/commands/context.ts";
import { skill } from "../../src/commands/skill.ts";
import { PortmatesError } from "../../src/types.ts";
import { fake } from "../cli/fakes.ts";
import { folder, tempFolder } from "../registry/helpers.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TEXT = readFileSync(join(ROOT, "skill/SKILL.md"), "utf8");
const CLAUDE = ".claude/skills/portmates-dev-server/SKILL.md";
const CODEX = ".agents/skills/portmates-dev-server/SKILL.md";

/** A home folder in which the tools with these folders are used. */
function setUp(t: TestContext, signs: string[], overrides: Partial<Context> = {}) {
  const home = folder(tempFolder(t), "person");
  for (const sign of signs) folder(home, sign);
  const printed = { out: "", err: "" };
  const { context } = fake(home, {
    homeDir: home,
    out: (text) => {
      printed.out += `${text}\n`;
    },
    err: (text) => {
      printed.err += `${text}\n`;
    },
    ...overrides,
  });
  const install = async (yes = true) => {
    printed.out = "";
    printed.err = "";
    const code = await skill(context, "install", yes);
    return { code, ...printed };
  };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  return {
    home,
    context,
    printed,
    install,
    put,
    read: (path: string) => readFileSync(join(home, path), "utf8"),
  };
}

test("the front matter fits what Claude Code and Codex ask for", () => {
  const [, front = ""] = /^---\n(.*?)\n---\n/s.exec(TEXT) ?? [];
  const fields = new Map(
    front.split("\n").map((line) => {
      const colon = line.indexOf(": ");
      return [line.slice(0, colon), line.slice(colon + 2)] as const;
    }),
  );
  assert.deepEqual([...fields.keys()], ["name", "description"]);
  const name = fields.get("name") ?? "";
  assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(name.length <= 64);
  // The folder it is installed in has to have the same name.
  assert.equal(name, CLAUDE.split("/").at(-2));
  const description = fields.get("description") ?? "";
  assert.ok(description.length > 0 && description.length <= 1024);
  // Either would make the unquoted value mean something else in YAML.
  assert.doesNotMatch(description, /: | #/);
});

test("prints the skill as it is", async (t) => {
  const { context, printed, home } = setUp(t, [".claude"]);
  assert.equal(await skill(context, undefined, false), 0);
  assert.deepEqual(printed, { out: TEXT, err: "" });
  assert.deepEqual(readdirSync(join(home, ".claude")), []);
});

test("another action is a mistake in the command line", async (t) => {
  const { context } = setUp(t, [".claude"]);
  await assert.rejects(skill(context, "remove", true), (error) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /no "remove".*portmates skill install/);
    return true;
  });
});

test("installs for the tools that are there, and only for those", async (t) => {
  for (const [signs, there, missing] of [
    [[".claude", ".codex"], [CLAUDE, CODEX], []],
    [[".claude"], [CLAUDE], [".agents"]],
    [[".codex"], [CODEX], [".claude"]],
    // Other tools share ~/.agents, so it alone doesn't mean Codex.
    [[".claude", ".agents"], [CLAUDE], [CODEX]],
  ] as const) {
    const { home, install, read } = setUp(t, [...signs]);
    const { code, out, err } = await install();
    assert.equal(code, 0);
    assert.equal(err, "");
    for (const path of there) {
      assert.ok(read(path).startsWith(TEXT));
      assert.ok(out.includes(`~/${path}`), out);
      // Nothing temporary stays behind.
      assert.deepEqual(readdirSync(dirname(join(home, path))), ["SKILL.md"]);
    }
    for (const path of missing) assert.ok(!existsSync(join(home, path)), path);
  }
});

test("without either tool it says what to do", async (t) => {
  const { install, home } = setUp(t, []);
  await assert.rejects(install(), (error) => {
    assert.ok(error instanceof PortmatesError);
    assert.match(error.message, /Neither.*~\/\.claude and ~\/\.codex.*portmates skill/);
    return true;
  });
  assert.deepEqual(readdirSync(home), []);
});

test("names the files and asks before writing", async (t) => {
  const seen: string[] = [];
  let answer = false;
  const { home, context, install, printed } = setUp(t, [".claude", ".codex"]);
  context.confirm = async () => {
    seen.push(printed.out);
    assert.ok(!existsSync(join(home, ".claude/skills")));
    return answer;
  };
  const no = await install(false);
  assert.equal(no.code, 1);
  assert.match(no.out, /Nothing was changed/);
  assert.ok(seen[0]?.includes(`~/${CLAUDE}  (Claude Code)`));
  assert.ok(seen[0]?.includes(`~/${CODEX}  (Codex)`));
  assert.ok(!existsSync(join(home, ".claude/skills")));
  assert.ok(!existsSync(join(home, ".agents")));

  answer = true;
  assert.equal((await install(false)).code, 0);
  assert.ok(existsSync(join(home, CLAUDE)));
  assert.ok(existsSync(join(home, CODEX)));
});

test("without a terminal it needs --yes, and still names the files", async (t) => {
  const { install, home } = setUp(t, [".claude"]);
  await assert.rejects(install(false), (error) => {
    assert.ok(error instanceof PortmatesError);
    assert.match(error.message, /--yes/);
    assert.ok(error.message.includes(CLAUDE));
    return true;
  });
  assert.ok(!existsSync(join(home, ".claude/skills")));
});

test("installing again changes nothing and doesn't ask", async (t) => {
  const { install, read } = setUp(t, [".claude"]);
  await install();
  const before = read(CLAUDE);
  const again = await install(false);
  assert.equal(again.code, 0);
  assert.match(again.out, /Claude Code already has it/);
  assert.equal(read(CLAUDE), before);
});

test("replaces an older one that Portmates wrote", async (t) => {
  const { install, read, put } = setUp(t, [".claude"]);
  await install();
  const current = read(CLAUDE);
  // What an earlier version wrote: another text, with the line that belongs to it.
  const old = "---\nname: old\n---\nOld.\n";
  const sum = createHash("sha256").update(old).digest("hex").slice(0, 16);
  put(CLAUDE, `${old}\n<!-- Written by \`portmates skill install\`. ${sum} -->\n`);
  const { code } = await install();
  assert.equal(code, 0);
  assert.equal(read(CLAUDE), current);
});

test("leaves a file alone that somebody else wrote or changed", async (t) => {
  const { install, read, put, home } = setUp(t, [".claude", ".codex"]);
  put(CLAUDE, "My own skill.\n");
  const first = await install();
  // The other tool still gets it.
  assert.equal(first.code, 1);
  assert.match(
    first.err,
    /Not installed for Claude Code: ~\/\.claude.*wasn't written by Portmates/,
  );
  assert.equal(read(CLAUDE), "My own skill.\n");
  assert.ok(existsSync(join(home, CODEX)));

  for (const change of [
    () => appendFileSync(join(home, CODEX), "And my own rule.\n"),
    () => put(CODEX, read(CODEX).replace("Never run", "Always run")),
  ]) {
    change();
    const changed = read(CODEX);
    const { code, err } = await install();
    assert.equal(code, 1);
    assert.match(err, /Not installed for Codex.*changed since/);
    assert.equal(read(CODEX), changed);
  }
});

test("never follows a link out of the skills folder", async (t) => {
  const { install, home, put, read } = setUp(t, [".claude", ".codex"]);
  const outside = folder(home, "outside");
  folder(home, ".claude/skills");
  symlinkSync(outside, join(home, ".claude/skills/portmates-dev-server"));
  put("target.md", "Mine.\n");
  folder(dirname(join(home, CODEX)));
  symlinkSync(join(home, "target.md"), join(home, CODEX));

  const { code, err } = await install();
  assert.equal(code, 1);
  assert.match(err, /Claude Code: .*portmates-dev-server is a link/);
  assert.match(err, /Codex: .*SKILL\.md is a link/);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(read("target.md"), "Mine.\n");
  assert.ok(lstatSync(join(home, CODEX)).isSymbolicLink());
});

test("a link that appears while the question is open isn't followed either", async (t) => {
  const { install, home, context } = setUp(t, [".claude"]);
  const outside = folder(home, "outside");
  context.confirm = async () => {
    folder(home, ".claude/skills");
    symlinkSync(outside, join(home, ".claude/skills/portmates-dev-server"));
    return true;
  };
  const { code, err } = await install(false);
  assert.equal(code, 1);
  assert.match(err, /is a link/);
  assert.deepEqual(readdirSync(outside), []);
});

test("a skills folder kept elsewhere is named as it is, and written once when shared", async (t) => {
  const { install, home } = setUp(t, [".claude", ".codex", ".agents"]);
  const shared = folder(home, "dotfiles/skills");
  symlinkSync(shared, join(home, ".claude/skills"));
  symlinkSync(shared, join(home, ".agents/skills"));
  const { code, out } = await install();
  assert.equal(code, 0);
  assert.equal(
    out,
    "Installed for Claude Code and Codex: ~/dotfiles/skills/portmates-dev-server/SKILL.md\n",
  );
  assert.deepEqual(readdirSync(shared), ["portmates-dev-server"]);
});

test("a skills folder that isn't one is reported", async (t) => {
  const { install, put, home } = setUp(t, [".claude", ".codex", ".agents"]);
  put(".claude/skills", "");
  symlinkSync(join(home, "nowhere"), join(home, ".agents/skills"));
  const { code, err } = await install();
  assert.equal(code, 1);
  assert.match(err, /~\/\.claude\/skills isn't a folder/);
  assert.match(err, /~\/\.agents\/skills isn't a folder/);
});

test("a package contains the skill where the built command looks for it", () => {
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  ) as { files: { path: string }[] }[];
  assert.ok(packed[0]?.files.some(({ path }) => path === "skill/SKILL.md"));
});
