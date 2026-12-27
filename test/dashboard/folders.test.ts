import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { offerLines, whatIsIn, withLooks } from "../../src/dashboard/folders.ts";
import {
  type ClearAction,
  goingOn,
  type State,
  withResult,
  withStatus,
} from "../../src/dashboard/state.ts";
import { width } from "../../src/dashboard/text.ts";
import { draw, outputPage } from "../../src/dashboard/view.ts";
import type { Look } from "../../src/worktree-folder.ts";
import {
  after,
  bakeryWorktrees,
  families,
  finishedIn,
  HOME,
  key,
  lines,
  NOW,
  open,
  press,
  pressAll,
  project,
  ranBefore,
  status,
  until,
} from "./helpers.ts";

const GB = 1024 ** 3;
const DATA = ["packages/web/.convex", "packages/web/.wrangler"];
const can = (size = 1.35 * GB, ignored = DATA): Look => ({ size, ignored });
const OWN: Look = { why: "its .env.local isn’t the main checkout’s", about: "file" };
const LOOKS = [can(), can(), can(), can(1.35 * GB, []), OWN];

const questionOf = ({ question }: State): ClearAction => {
  assert.ok(question?.kind === "clear");
  return question;
};
/** The question that c asks, once it is known which folders can go. */
const asked = (looks = LOOKS, read = families): State => {
  const state = after(read, "c");
  return withLooks(state, questionOf(state).finished, looks);
};
const tall = outputPage({ columns: 100, rows: 34 });
const with_ = (state: State, ...keys: string[]): State =>
  keys.reduce((now, name) => press(now, key(name), tall).state, state);
const shown = (state: State, columns = 100, rows = 34) => lines(state, columns, rows).join("\n");

/** The example in docs/dashboard.md that has these words. */
function exampleWith(words: string): string[] {
  const spec = readFileSync(new URL("../../docs/dashboard.md", import.meta.url), "utf8");
  const blocks = [...spec.matchAll(/```text\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? "");
  return (blocks.find((block) => block.includes(words)) ?? assert.fail(words)).split("\n");
}

describe("deleting the folders of finished worktrees", () => {
  it("d is there once it is known which can go, as in docs/dashboard.md", () => {
    const early = after(families, "c");
    assert.doesNotMatch(shown(early), /With d|d forget/);
    assert.equal(press(early, key("d"), tall).state.question, early.question);
    const offer = exampleWith("With d, 4 of their");
    assert.deepEqual(lines(asked(), 100, 34).slice(-offer.length), offer);
    const sure = exampleWith("Delete the folders of 4");
    assert.deepEqual(lines(with_(asked(), "d"), 100, 34).slice(-sure.length), sure);
  });

  it("has the design's colours", () => {
    const spans = draw(with_(asked(), "d"), { columns: 100, rows: 34, homeDir: HOME, now: NOW })
      .flatMap((line) => line.spans)
      .filter(({ text }) => /This can’t|keeps its|^\.convex/.test(text));
    assert.deepEqual(spans.slice(0, 2), [
      {
        text: "  Delete the folders of 4 worktrees? This can’t be undone.",
        bold: true,
        color: "red",
      },
      { text: ".convex and .wrangler in packages/web", faint: true },
    ]);
    assert.deepEqual(spans.at(-1), { text: "  ▲ gift-cards keeps its folder.", color: "yellow" });
    const [offer] = offerLines(questionOf(asked()), {
      columns: 100,
      rows: 34,
      homeDir: HOME,
      now: NOW,
    });
    const bold = offer?.spans.filter((span) => span.bold).map(({ text }) => text);
    assert.deepEqual(bold, ["d", "5.4 GB"]);
  });

  it("isn't there when no folder can go", () => {
    const state = asked(LOOKS.map(() => OWN));
    assert.doesNotMatch(shown(state), /With d|d forget/);
    assert.equal(with_(state, "d").question, state.question);
    assert.equal(shown(state), shown(after(families, "c")));
  });

  it("y in the first question only forgets, whatever is known", () => {
    const { action } = press(asked(), key("y"), tall);
    assert.ok(action?.kind === "clear");
    assert.equal(action.deleting, undefined);
  });

  it("only y after d deletes, and esc or n goes back to the first question", () => {
    const sure = with_(asked(), "d");
    assert.equal(questionOf(sure).deleting, true);
    for (const no of ["esc", "n"]) assert.deepEqual(with_(sure, no), asked());
    for (const other of ["d", "enter", "x", "q", "c"]) {
      const step = press(sure, key(other), tall);
      assert.deepEqual([step.state.question, step.action], [sure.question, null], other);
    }
    const { state, action } = press(sure, key("y"), tall);
    assert.deepEqual(action, sure.question);
    assert.equal(state.question, null);
    assert.equal(state.message?.text, "Deleting 4 folders…");
    assert.equal(
      goingOn(action ? [action] : []),
      "Forgetting 5 finished worktrees and deleting 4 folders…",
    );
  });

  it("letters that arrive together can't answer the second question", () => {
    const { state, actions } = pressAll(asked(), [key("d"), key("y")]);
    assert.deepEqual(actions, []);
    assert.equal(questionOf(state).deleting, true);
  });

  it("the answer counts only for the question that it is about", () => {
    const first = after(families, "c");
    const { finished } = questionOf(first);
    const closed = with_(first, "esc");
    assert.equal(withLooks(closed, finished, LOOKS), closed);
    const again = with_(closed, "c");
    assert.equal(withLooks(again, finished, LOOKS), again);
  });

  it("a read keeps the question and what is known, until one isn't finished any more", () => {
    const sure = with_(asked(), "d");
    assert.deepEqual(withStatus(sure, families).question, sure.question);
    const fewer = { ...families, finished: finishedIn(bakeryWorktrees.slice(2)) };
    const state = withStatus(sure, fewer);
    assert.equal(state.question, null);
    assert.match(state.message?.text ?? "", /nothing was forgotten/);
  });

  it("the message is what is said about how it went", () => {
    const step = press(with_(asked(), "d"), key("y"), tall);
    assert.ok(step.action);
    const said = ["Forgot 5 worktrees and deleted 4 of their folders. That freed 5.4 GB."];
    const { message } = withResult(step.state, step.action, null, undefined, said);
    assert.deepEqual([message?.text, message?.error], [said[0], false]);
  });

  it("reads well for one, for all of them, and beside projects that are gone", () => {
    const one = { ...families, finished: finishedIn(bakeryWorktrees.slice(5)) };
    const single = asked([can(GB, [])], one);
    assert.match(shown(single), /\n {2}With d, its folder goes too\. That frees 1\.0 GB\.\n/);
    assert.match(shown(single), /y forget it {3}d forget it and delete its folder {3}esc keep it$/);
    const sure = shown(with_(single, "d"));
    assert.match(sure, /Delete the folder of 1 worktree\? This can’t be undone\./);
    assert.match(sure, /What is in it goes for good\. Its branch stays, and everything on it\./);
    assert.match(sure, /y forget it, delete its folder {3}esc back$/);
    assert.match(shown(asked(LOOKS.map(() => can()))), /With d, their folders go too\./);

    const lost = project("lost", { state: "stopped", gone: true });
    const both = shown(asked(LOOKS, { ...families, projects: [...families.projects, lost] }));
    assert.match(both, /Folders and branches stay\./);
    assert.match(both, /With d, 4 folders of finished ones go too\./);
    assert.doesNotMatch(both, /never touches/);
  });

  it("uses whole names for worktrees of several projects", () => {
    const names = [ranBefore("shop-a", { of: "shop" }), ranBefore("blog-a", { of: "blog" })];
    const state = asked([can(), OWN], { ...status(names), finished: finishedIn(names) });
    const sure = shown(with_(state, "d"));
    assert.match(sure, /\n {2}shop-a +1\.4 GB/);
    assert.match(sure, /▲ blog-a keeps its folder\./);
  });

  it("says where the folders are that git ignores", () => {
    assert.equal(whatIsIn([]), "");
    assert.equal(whatIsIn(["data"]), "data");
    assert.equal(
      whatIsIn(["data", "a/.convex", "a/.wrangler", "b/c/dist"]),
      ".convex and .wrangler in a, dist in b/c, and data at the top",
    );
    assert.doesNotMatch(whatIsIn(["a\x1b[2J/b\n"]), /\p{Cc}/u);
  });

  it("y is only there when every folder is named", () => {
    const names = Array.from({ length: 12 }, (_, i) => ranBefore(`shop-fix-${i}`, { of: "shop" }));
    const many = asked(
      names.map(() => can()),
      { ...status(names), finished: finishedIn(names) },
    );
    for (const columns of [40, 60, 80, 100, 160]) {
      for (const rows of [10, 14, 20, 24, 34, 50]) {
        const page = outputPage({ columns, rows });
        const sure = press(many, key("d"), page).state;
        const at = shown(sure, columns, rows);
        const what = `${columns} × ${rows}\n${at}`;
        for (const line of at.split("\n")) assert.ok(width(line) <= columns, what);
        const { action } = press(sure, key("y"), page);
        const isNamed = names.every(({ checkout }) =>
          new RegExp(`${checkout.name.slice("shop-".length)}\\b`).test(at.replaceAll("\n  ", " ")),
        );
        assert.equal(action !== null, isNamed, what);
        assert.equal(/ y forget 12/.test(at), isNamed, what);
        if (!isNamed) assert.match(at.replace(/\s+/g, " "), /no room here to name/, what);
        assert.match(at, /esc back$/, what);
      }
    }
  });
});

describe("looking at the folders", () => {
  it("doesn't hold up the question, and ends with it", async (t) => {
    let answer: (looks: Look[]) => void = () => {};
    const signals: AbortSignal[] = [];
    const cleared: ClearAction[] = [];
    const dashboard = open(t, {
      status: families,
      lookAtFolders: (_checkouts, signal) => {
        signals.push(signal);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      clearWithFolders: async (action) => {
        cleared.push(action);
        const { projects } = dashboard.status;
        const isLeft = ({ checkout }: (typeof projects)[number]) =>
          !action.checkouts.some(({ name }) => name === checkout.name);
        dashboard.status = { ...families, projects: projects.filter(isLeft) };
        return ["Forgot 5 worktrees.", "The folder of gift-cards is still there."];
      },
    });
    const { screen, type } = dashboard;
    const says = (words: string) => () => screen.text().includes(words);
    await until("the list", says("c clear 5 finished"), screen);
    assert.equal(signals.length, 0);
    type("c");
    await until("the question", says("Forget 5 finished worktrees?"), screen);
    assert.ok(!says("d forget them")());
    type("\x1b");
    await until("the end of the look", () => signals[0]?.aborted === true, screen);
    type("c");
    await until("another look", () => signals.length === 2, screen);
    answer(LOOKS);
    await until("the offer", says("d forget them and delete 4 folders"), screen);
    type("d");
    await until("the second question", says("This can’t be undone."), screen);
    type("y");
    await until("the result", says("The folder of gift-cards is still there."), screen);
    assert.deepEqual([cleared.length, cleared[0]?.deleting, signals.length], [1, true, 2]);
  });

  it("that fails offers nothing", async (t) => {
    let looks = 0;
    const { screen, type } = open(t, {
      status: families,
      lookAtFolders: async () => {
        looks += 1;
        throw new Error("no");
      },
    });
    await until("the list", () => screen.text().includes("c clear 5"), screen);
    type("c");
    await until("the question", () => looks === 1, screen);
    type("d");
    type("y");
    await until("the result", () => /Forgot 5 finished worktrees\./.test(screen.text()), screen);
    assert.equal(looks, 1);
  });
});
