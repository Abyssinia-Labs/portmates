import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findProject } from "../../src/config.ts";
import { explainElsewhere } from "../../src/elsewhere.ts";
import { openRegistry } from "../../src/registry.ts";
import { config, folder, git, repository, tempFolder } from "./helpers.ts";

/** What is said, taken apart: the file it names, and what should be in it. */
async function explained(dir: string, silent: number[], elsewhere: number[]) {
  const checkout = await openRegistry().ensure(dir);
  const text = await explainElsewhere(
    checkout,
    checkout.ports.filter(({ publicPort }) => silent.includes(publicPort)),
    elsewhere,
  );
  const lines = text.split("\n");
  const file = / in (\/.*portmates\.json)/.exec(lines[1] ?? "")?.[1] ?? "";
  return { text, lines, file, content: lines[2] ?? "" };
}

test("without a portmates.json, the one to add is complete", async (t) => {
  const dir = repository(tempFolder(t), "shop");
  const { lines, file, content } = await explained(dir, [3000], [5173]);
  assert.deepEqual(lines, [
    "shop doesn't answer on port 3000, where Portmates expects it, but it does on 5173.",
    `If that is where it always runs, this has to be in ${join(dir, "portmates.json")}:`,
    '{ "apps": { "web": { "port": 5173 } } }',
  ]);
  writeFileSync(file, content);
  assert.deepEqual((await findProject(dir)).apps, [{ app: "web", publicPort: 5173 }]);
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

  config(dir, { name: "My Shop" });
  const onlyName = await explained(dir, [3000], [5173]);
  assert.equal(onlyName.content, '{ "name": "My Shop", "apps": { "web": { "port": 5173 } } }');
});

test("with several ports it is said to be a guess", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const two = await explained(dir, [3000], [5173, 8787]);
  assert.match(two.text, /but it does on 5173 and 8787\./);
  assert.match(two.content, /"port": 5173/);
  assert.match(two.lines[3] ?? "", /guess/);

  config(dir, { apps: { web: { port: 3000 }, admin: { port: 3001 } } });
  const one = await explained(dir, [3000, 3001], [5173]);
  assert.match(one.text, /port 3000 or 3001, .*on 5173\./);
  assert.deepEqual(JSON.parse(one.content).apps, { web: { port: 5173 }, admin: { port: 3001 } });
  assert.match(one.lines[3] ?? "", /guess/);
});

test("in a worktree, the file belongs in the main checkout, unless it has its own", async (t) => {
  const root = tempFolder(t);
  const main = repository(root, "shop");
  const tree = join(main, ".claude", "worktrees", "fix");
  git(main, "worktree", "add", "-q", tree);
  const none = await explained(tree, [3000], [5173]);
  assert.equal(none.file, join(main, "portmates.json"));
  assert.match(none.text, /the main checkout's, which its worktrees use too/);

  config(main, { name: "store" });
  const shared = await explained(tree, [3000], [5173]);
  assert.equal(shared.file, join(main, "portmates.json"));
  assert.equal(shared.content, '{ "name": "store", "apps": { "web": { "port": 5173 } } }');

  config(tree, {});
  const own = await explained(tree, [3000], [5173]);
  assert.equal(own.file, join(tree, "portmates.json"));
  assert.doesNotMatch(own.text, /main checkout/);
  assert.equal(readFileSync(join(main, "portmates.json"), "utf8"), '{"name":"store"}');
});

test("a worktree of a bare repository gets a file of its own", async (t) => {
  const root = tempFolder(t);
  const bare = join(root, "shop", ".bare");
  git(root, "clone", "-q", "--bare", repository(root, "origin"), bare);
  const tree = join(root, "shop", "fix");
  git(bare, "worktree", "add", "-q", tree);
  assert.equal((await explained(tree, [3000], [5173])).file, join(tree, "portmates.json"));
});

test("a portmates.json that can't be read any more doesn't stop the explanation", async (t) => {
  const dir = folder(tempFolder(t), "shop");
  const checkout = await openRegistry().ensure(dir);
  config(dir, "{ nope");
  const text = await explainElsewhere(checkout, checkout.ports, [5173]);
  assert.match(text, /\n\{ "apps": \{ "web": \{ "port": 5173 \} \} \}$/);
});
