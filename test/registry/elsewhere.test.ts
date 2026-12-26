import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findProject } from "../../src/config.ts";
import {
  explainElsewhere,
  explainStrangePorts,
  findWrongPort,
  strangePorts,
} from "../../src/elsewhere.ts";
import { openRegistry } from "../../src/registry.ts";
import { config, folder, git, repository, tempFolder } from "./helpers.ts";

/** What is said, taken apart: the file it names, and what should be in it. */
async function explained(dir: string, silent: number[], elsewhere: number[]) {
  const registry = openRegistry();
  const checkout = await registry.ensure(dir);
  const { checkouts } = await registry.read();
  const missing = checkout.ports.filter(({ publicPort }) => silent.includes(publicPort));
  const text = await explainElsewhere(checkout, missing, elsewhere, checkouts);
  const lines = text.split("\n");
  const file = / in (\/.*portmates\.json)/.exec(lines[1] ?? "")?.[1] ?? "";
  const wrong = await findWrongPort(checkout, missing, elsewhere, checkouts);
  return { text, lines, file, content: lines[2] ?? "", wrong };
}

test("without a portmates.json, it is the command that chooses the port", async (t) => {
  const dir = repository(tempFolder(t), "shop");
  const { lines, wrong } = await explained(dir, [3000], [5173]);
  assert.deepEqual(lines, [
    "shop doesn't answer on port 3000, where Portmates expects it, but it does on 5173.",
    "If 5173 is where it always runs, choose that port:",
    "portmates setup shop --port 5173",
    "If its server isn't a Node program, its start command has to take the port from " +
      "Portmates too: portmates start shop -- <command> --port {5173}",
  ]);
  assert.deepEqual(wrong.choose, { name: "shop", port: 5173, isMain: false });
  // Whoever shows the file instead gets a complete one.
  writeFileSync(wrong.file, wrong.config);
  assert.deepEqual((await findProject(dir)).apps, [{ app: "web", publicPort: 5173 }]);
});

test("a port that was set since the project started only needs a new start", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const registry = openRegistry();
  const { ports, ...shop } = await registry.ensure(dir);
  const explain = async () =>
    explainElsewhere({ ...shop, ports }, ports, [5173], (await registry.read()).checkouts);
  await registry.setPort("shop", 5173);
  assert.match(await explain(), /on 5173\.\nPort 5173 was set for it by now, .* next start\.$/);
  await registry.setPort("shop", null);
  assert.match(await explain(), /portmates setup shop --port 5173/);
  config(dir, { apps: { web: { port: 5173 } } });
  assert.match(await explain(), /on 5173\.\nPort 5173 was set for it by now/);
});

test("a server that took the next port gets its usual one", async (t) => {
  const root = tempFolder(t);
  const registry = openRegistry();
  const dir = folder(root, "shop");
  const alone = await explained(dir, [3000], [5174]);
  assert.equal(alone.wrong.usual, undefined);
  assert.equal(alone.wrong.choose?.port, 5174, "nobody has 5173, so 5174 is its own");

  await registry.ensure(folder(root, "bakery"));
  await registry.setPort("bakery", 5173);
  const { lines, wrong } = await explained(dir, [3000], [5174]);
  assert.deepEqual(lines.slice(0, 3), [
    "shop doesn't answer on port 3000, where Portmates expects it, but it does on 5174.",
    "Its usual port is probably 5173: another project has that one, so it took the next. " +
      "Choose 5173, which projects can share:",
    "portmates setup shop --port 5173",
  ]);
  assert.deepEqual([wrong.usual, wrong.found, wrong.choose?.port], [5173, [5174], 5173]);
  assert.match(wrong.config, /"port": 5173/);
  // 5174 is free, so what is on 5175 didn't come from 5173.
  assert.equal((await explained(dir, [3000], [5175])).wrong.usual, undefined);
  assert.equal((await explained(dir, [3000], [3001])).wrong.usual, undefined);

  // Once that is chosen while it runs, it only needs a new start.
  const { ports, ...shop } = await registry.ensure(dir);
  await registry.setPort("shop", 5173);
  const { checkouts } = await registry.read();
  const said = await explainElsewhere({ ...shop, ports }, ports, [5174], checkouts);
  assert.match(said, /\nPort 5173 was set for it by now/);
  // It doesn't listen there after all, so nothing is gained by saying the same again.
  assert.equal((await explained(dir, [5173], [5174])).wrong.choose?.port, 5174);
});

test("what is in a portmates.json stays, except for the port", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  config(dir, {
    $schema: "https://x/a\nb",
    name: "My Shop",
    apps: { web: { port: 3000 }, admin: { port: 3001 } },
  });
  const { text, content } = await explained(dir, [3001], [4321]);
  assert.match(text, /^my-shop doesn't answer on port 3001, /);
  assert.deepEqual(JSON.parse(content), {
    $schema: "https://x/a\nb",
    name: "My Shop",
    apps: { web: { port: 3000 }, admin: { port: 4321 } },
  });

  assert.equal((await explained(dir, [3001], [4321])).wrong.choose, undefined);

  // It names no port, so a choice counts.
  config(dir, { name: "My Shop" });
  const onlyName = await explained(dir, [3000], [5173]);
  assert.equal(onlyName.content, "portmates setup my-shop --port 5173");
  assert.equal(onlyName.wrong.config, '{ "name": "My Shop", "apps": { "web": { "port": 5173 } } }');
});

test("with several ports it is said to be a guess", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const two = await explained(dir, [3000], [5173, 8787]);
  assert.match(two.text, /but it does on 5173 and 8787\./);
  assert.match(two.content, /--port 5173$/);
  assert.match(two.lines[3] ?? "", /guess/);

  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  const one = await explained(dir, [3000, 3001], [5173]);
  assert.match(one.text, /port 3000 or 3001, .*on 5173\./);
  assert.deepEqual(JSON.parse(one.content).apps, { web: { port: 5173 }, admin: { port: 3001 } });
  assert.match(one.lines[3] ?? "", /guess/);
});

test("in a worktree, it is about the main checkout, unless it has its own choice", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(root, "fix");
  git(main, "worktree", "add", "-q", tree);
  // Nothing to choose it for yet.
  assert.equal(
    (await explained(tree, [3000], [5173])).content,
    "portmates setup shop-fix --port 5173",
  );

  const registry = openRegistry();
  await registry.ensure(main);
  const followed = await explained(tree, [3000], [5173]);
  assert.equal(followed.content, "portmates setup shop --port 5173");
  assert.match(
    followed.text,
    /choose that port for the main checkout, which its worktrees follow:/,
  );
  assert.equal(followed.wrong.choose?.isMain, true);

  await registry.setPort("shop-fix", 4000);
  const own = await explained(tree, [4000], [5173]);
  assert.equal(own.content, "portmates setup shop-fix --port 5173");
  assert.doesNotMatch(own.text, /main checkout/);
});

test("in a worktree, the file belongs in the main checkout, unless it has its own", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(main, ".claude", "worktrees", "fix");
  git(main, "worktree", "add", "-q", tree);
  const none = await explained(tree, [3000], [5173]);
  assert.equal(none.wrong.file, join(main, "portmates.json"));
  assert.equal(none.wrong.shared, true);

  const apps = { web: { port: 3000 } };
  config(main, { name: "store", apps });
  const shared = await explained(tree, [3000], [5173]);
  assert.equal(shared.file, join(main, "portmates.json"));
  assert.match(shared.text, /the main checkout's, which its worktrees use too/);
  assert.equal(shared.content, '{ "name": "store", "apps": { "web": { "port": 5173 } } }');

  config(tree, { apps });
  const own = await explained(tree, [3000], [5173]);
  assert.equal(own.file, join(tree, "portmates.json"));
  assert.doesNotMatch(own.text, /main checkout/);
  const kept = JSON.parse(readFileSync(join(main, "portmates.json"), "utf8"));
  assert.deepEqual(kept, { name: "store", apps });
});

test("a worktree of a bare repository gets a file of its own", async (t) => {
  const root = tempFolder(t);
  const bare = join(root, "shop", ".bare");
  git(root, "clone", "-q", "--bare", repository(root, "origin"), bare);
  const tree = join(root, "shop", "fix");
  git(bare, "worktree", "add", "-q", tree);
  assert.equal((await explained(tree, [3000], [5173])).wrong.file, join(tree, "portmates.json"));
});

test("a portmates.json that can't be read any more doesn't stop the explanation", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const checkout = await openRegistry().ensure(dir);
  config(dir, "{ nope");
  const text = await explainElsewhere(checkout, checkout.ports, [5173], [checkout]);
  assert.match(text, /\n\{ "apps": \{ "web": \{ "port": 5173 \} \} \}$/);
});

test("only braces that can hardly mean anything but a port count as one", () => {
  const found = (...command: string[]) => strangePorts(command, [{ publicPort: 3000 }]);
  assert.deepEqual(
    found("{4519}", "--port={4519}", "localhost:{5000}/x", "a --port {6000} b"),
    [4519, 5000, 6000],
  );
  assert.deepEqual(found("{3000}", "{80}", "{123456}", "\\d{4519}", "[a-z]{1000}", ".{1000}"), []);
  assert.deepEqual(found("$".concat("{4519}"), "x{4519}", "{4519}x", "(a){4519}", "{a,4519}"), []);
});

/** What is said about this command in the project's folder. */
async function strange(dir: string, ...command: string[]): Promise<string> {
  const registry = openRegistry();
  const { ports } = await registry.ensure(dir);
  const { checkouts } = await registry.read();
  const apps = ports.map(({ app, publicPort }) => ({ app, publicPort }));
  return explainStrangePorts(dir, command, apps, strangePorts(command, apps), checkouts);
}

test("a port in braces that isn't known comes with what makes it known", async (t) => {
  const root = tempFolder(t);
  const dir = folder(root, "shop");
  assert.deepEqual((await strange(dir, "x", "{4519}")).split("\n"), [
    "Its command has {4519}, but Portmates takes port 3000 for granted until another one is " +
      "chosen. If 4519 is its port, choose that:",
    "portmates setup shop --port 4519",
    "If it isn't, write {3000} in the command.",
  ]);
  assert.match(
    await strange(dir, "{42001}"),
    /not from 42000 to 42999\. In braces, write \{3000\}/,
  );

  // Several ports are for the file, which is then complete.
  const several = async (...command: string[]) => {
    const [first = "", last = ""] = (await strange(dir, ...command)).split("\n");
    assert.ok(first.includes(`This has to be in ${join(dir, "portmates.json")}`), first);
    return JSON.parse(last).apps;
  };
  const both = { web: { port: 3000 }, app2: { port: 4519 } };
  assert.deepEqual(await several("{3000}", "{4519}"), both);
  const others = { web: { port: 4519 }, app2: { port: 4520 } };
  assert.deepEqual(await several("{4519}", "{4520}"), others);

  await openRegistry().setPort("shop", 4519);
  const chosen = await strange(dir, "{3000}");
  assert.match(chosen, /its port is 4519, as chosen with `portmates setup`\. So write \{4519\}/);
  assert.match(chosen, /\nportmates setup shop --port 3000$/);

  config(dir, { apps: { web: { port: 5173 } } });
  const file = await strange(dir, "{3000}");
  assert.match(file, /its port is 5173, as .*portmates\.json says\. So write \{5173\}/);
  assert.doesNotMatch(file, /portmates setup/);
});
