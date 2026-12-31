import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { cleanUp } from "../../src/clean-up/index.ts";
import { readKept } from "../../src/clean-up/kept.ts";
import { readMarks } from "../../src/clean-up/records.ts";
import {
  actOnCleanUp,
  previewCleanUp,
  readCleanUps,
} from "../../src/commands/clean-up-on-screen.ts";
import type { CleanUpQuestion } from "../../src/dashboard/clean-up.ts";
import type { DashboardOptions } from "../../src/dashboard.ts";
import type { ProjectStatus } from "../../src/types.ts";
import { yard } from "../clean-up/helpers.ts";
import { fake, proxyOn3000 } from "./fakes.ts";

const terminal = {
  input: {} as DashboardOptions["input"],
  output: {} as DashboardOptions["output"],
};
const never = new AbortController().signal;

async function setUp(t: TestContext) {
  const y = await yard(t);
  const tools = fake(y.shop, { ...proxyOn3000, terminal });
  const { context } = tools;
  /** A worktree whose work is in main, last used this many days ago. */
  const finished = async (name: string, days = 3) => {
    const dir = y.worktree(name);
    await y.age(name, days);
    return dir;
  };
  const projects = async () =>
    (await context.registry.read()).checkouts.map(
      (checkout) => ({ checkout, state: "stopped" }) as ProjectStatus,
    );
  const read = async () => readCleanUps(context, await projects());
  /** The question of the dashboard, with what it would find. */
  const ask = async (): Promise<CleanUpQuestion> => {
    const { checkouts } = await context.registry.read();
    const question: CleanUpQuestion = {
      kind: "cleanUp",
      dir: y.shop,
      name: "shop",
      finished: checkouts.filter(({ mainDir }) => mainDir !== undefined),
      isOn: false,
    };
    return { ...question, preview: await previewCleanUp(context, question, never) };
  };
  const shop = async () =>
    (await context.registry.read()).checkouts.find(({ name }) => name === "shop");
  return { ...y, ...tools, finished, read, ask, shop };
}

test("the question has what would go, and y cleans up exactly that", async (t) => {
  const { finished, ask, read, context, calls } = await setUp(t);
  const [old, fresh] = [await finished("old"), await finished("fresh", 0)];
  await context.registry.ensure(fresh);
  assert.equal(await read(), null, "nothing is said before the first one");

  const question = await ask();
  assert.ok(typeof question.preview === "object");
  const { worktrees, staying, main } = question.preview;
  assert.equal(main, "main");
  assert.deepEqual(
    worktrees.map(({ dir, isFresh }) => [dir, isFresh]),
    [[old, false]],
  );
  // Only the ones that Portmates lists are explained.
  assert.deepEqual(staying, [{ name: "shop-fresh", why: "it was used in the last 2 days" }]);

  const later = await finished("later");
  const said = (await actOnCleanUp(context, question)).join("\n");
  assert.match(said, /^Cleaned up \d worktrees?.*\. v shows what you can bring back\.$/s);
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(later), "it wasn't in the question");
  assert.deepEqual(
    calls.filter((call) => call === "install daily item"),
    [],
    "y doesn't turn anything on",
  );
});

test("one that changed after the question stays, and that is said", async (t) => {
  const { finished, ask, context } = await setUp(t);
  const [one, two] = [await finished("one"), await finished("two")];
  const question = await ask();
  writeFileSync(join(two, "note.txt"), "note\n");
  const said = (await actOnCleanUp(context, question)).join("\n");
  assert.match(said, /Cleaned up 1 worktree/);
  assert.match(said, /1 stayed, because something about it changed\./);
  assert.deepEqual([existsSync(one), existsSync(two)], [false, true]);
});

test("a turns it on for the project as well", async (t) => {
  const { finished, ask, context, calls, shop } = await setUp(t);
  const dir = await finished("fix");
  const said = await actOnCleanUp(context, { ...(await ask()), always: true });
  assert.match(said.join("\n"), /From now on that happens once a day for shop\./);
  assert.equal(existsSync(dir), false);
  assert.equal((await shop())?.cleanUp, true);
  assert.ok(calls.includes("install daily item"));
});

test("the screen brings one back, deletes it for good, and stops asking", async (t) => {
  const { finished, ask, read, context, host, repository, age } = await setUp(t);
  const dir = await finished("fix");
  await actOnCleanUp(context, await ask());
  const [item] = (await read())?.kept ?? [];
  assert.ok(item);
  await actOnCleanUp(context, { kind: "bringBack", item });
  assert.ok(existsSync(dir));

  await age("fix", 3);
  await actOnCleanUp(context, await ask());
  const [again] = (await read())?.kept ?? [];
  assert.ok(again);
  assert.deepEqual(await actOnCleanUp(context, { kind: "dropKept", item: again }), [
    "Deleted shop-fix for good.",
  ]);
  assert.deepEqual(await readKept(), []);

  // One that needs a person.
  await context.registry.setCleanUp("shop", true);
  const mess = await finished("mess");
  writeFileSync(join(mess, "note.txt"), "note\n");
  await age("mess", 8);
  await cleanUp(host, repository);
  const [report] = (await read())?.reports ?? [];
  const [needs] = report?.needs ?? [];
  assert.ok(report && needs);
  const about = { top: report.top, project: report.name, needs };
  await actOnCleanUp(context, { kind: "stopAsking", needs });
  assert.equal((await readMarks()).get(mess)?.quiet, true);
  assert.ok(existsSync(mess));

  // With c, its file is kept, and comes back with it.
  const said = await actOnCleanUp(context, { kind: "keepAndClean", ...about });
  assert.match(said.join("\n"), /^Cleaned up shop-mess.*You can bring it back for 7 days\.$/);
  assert.equal(existsSync(mess), false);
  const [kept] = (await read())?.kept ?? [];
  assert.ok(kept);
  await actOnCleanUp(context, { kind: "bringBack", item: kept });
  assert.equal(readFileSync(join(mess, "note.txt"), "utf8"), "note\n");
});

test("nobody is asked for anything where it is off", async (t) => {
  const { finished, age, read, context, host, repository } = await setUp(t);
  await context.registry.setCleanUp("shop", true);
  const mess = await finished("mess");
  writeFileSync(join(mess, "note.txt"), "note\n");
  await age("mess", 8);
  await cleanUp(host, repository);
  assert.equal((await read())?.reports[0]?.needs.length, 1);
  await context.registry.setCleanUp("shop", false);
  assert.deepEqual((await read())?.reports[0]?.needs, []);
});

test("the setup on the screen turns it on and off", async (t) => {
  const { context, calls, shop, portmates } = await setUp(t);
  let scripts: Awaited<ReturnType<DashboardOptions["readScripts"]>> = [];
  const save = async (cleansUp: boolean) => {
    const checkout = await shop();
    assert.ok(checkout);
    context.runDashboard = async ({ readScripts, saveSetup }) => {
      scripts = await readScripts(checkout);
      assert.deepEqual(await saveSetup(checkout, { extras: [], cleansUp, scripts }), []);
      return 0;
    };
    assert.deepEqual(await portmates(), { code: 0, out: "", err: "" });
  };
  await save(true);
  assert.equal((await shop())?.cleanUp, true);
  await save(true);
  await save(false);
  assert.equal((await shop())?.cleanUp, undefined);
  const items = calls.filter((call) => String(call).includes("daily item"));
  assert.deepEqual(items, ["install daily item", "remove daily item"]);
});
