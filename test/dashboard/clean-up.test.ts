import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type CleanUpAction,
  type CleanUpQuestion,
  type Preview,
  withPreview,
} from "../../src/dashboard/clean-up.ts";
import { whatIsIn } from "../../src/dashboard/clean-up-view.ts";
import {
  type DashboardStatus,
  type State,
  withResult,
  withStatus,
} from "../../src/dashboard/state.ts";
import { width } from "../../src/dashboard/text.ts";
import { PortmatesError } from "../../src/types.ts";
import {
  after,
  cleaned,
  example,
  families,
  inSetup,
  key,
  lines,
  open,
  PREVIEW,
  press,
  pressAll,
  SCRIPTS,
  TO_BAKERY,
  until,
} from "./helpers.ts";

const shown = (state: State, columns = 100, rows = 34) => lines(state, columns, rows).join("\n");
const asked = after(families, ...TO_BAKERY, "c");
const questionOf = ({ question }: State): CleanUpQuestion => {
  assert.ok(question?.kind === "cleanUp");
  return question;
};
const knowing = (preview: Preview | string, state = asked): State =>
  withPreview(state, questionOf(state), preview);
const known = knowing(PREVIEW);
const none: Preview = { ...PREVIEW, worktrees: [], branches: [], staying: [] };
const then = (state: State, ...keys: string[]): State =>
  keys.reduce((now, name) => press(now, key(name)).state, state);
const actionOf = (state: State, name: string) => press(state, key(name)).action;
/** Clean-up is on for bakery, and its worktrees are still there. */
const isOn: DashboardStatus = {
  ...families,
  projects: families.projects.map((one) =>
    one.checkout.name === "bakery"
      ? { ...one, checkout: { ...one.checkout, cleanUp: true as const } }
      : one,
  ),
};
const SIZES = [40, 60, 80, 100, 160].flatMap((columns) =>
  [10, 14, 20, 24, 34, 50].map((rows) => [columns, rows] as const),
);
function assertFits(state: State, what: string) {
  for (const [columns, rows] of SIZES) {
    const drawn = lines(state, columns, rows);
    assert.ok(drawn.length <= rows, `${what}, ${columns} × ${rows}`);
    for (const line of drawn) {
      assert.ok(width(line) <= columns, `${what}, ${columns} × ${rows}: ${line}`);
      assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, what);
    }
  }
}

describe("the question about the finished worktrees of a project", () => {
  it("is there on the project and on one of them, as in docs/dashboard.md", () => {
    assert.deepEqual(lines(known, 100, 34).slice(-17), example(45));
    const onOne = after(families, ...TO_BAKERY, "right", "j", "j", "c");
    assert.deepEqual(onOne.question, asked.question);
  });

  it("only offers to forget them until it is known what would go", () => {
    assert.match(shown(asked), /Clean up 5 finished worktrees of bakery\?\n\n {2}Looking at what/);
    assert.match(shown(asked), /\n {2}f only forget them {3}esc leave them$/);
    for (const name of ["y", "a"]) assert.equal(actionOf(asked, name), null, name);
    assert.equal(actionOf(asked, "f")?.kind, "clear");
  });

  it("says why it can't be known, and offers the same", () => {
    const state = knowing("git isn’t there");
    assert.match(shown(state), /It can’t be told what would go: git isn’t there/);
    assert.match(shown(state), /\n {2}f only forget them {3}esc leave them$/);
    for (const name of ["y", "a"]) assert.equal(actionOf(state, name), null, name);
  });

  it("y cleans up what it showed, a does that from now on, f only forgets", () => {
    const question = questionOf(known);
    assert.deepEqual(actionOf(known, "y"), question);
    assert.deepEqual(actionOf(known, "a"), { ...question, always: true });
    const { finished } = question;
    assert.deepEqual(actionOf(known, "f"), { kind: "clear", checkouts: finished, finished });
    for (const name of ["esc", "n"]) {
      assert.equal(actionOf(known, name), null);
      assert.equal(then(known, name).question, null);
    }
    for (const name of ["d", "c", "x", "v"]) assert.deepEqual(then(known, name), known, name);
  });

  it("isn't offered twice while it goes on, and says how it went", () => {
    const step = press(known, key("y"));
    assert.ok(step.action);
    assert.match(shown(step.state), /Cleaning up bakery…/);
    assert.equal(then(step.state, "c").question, null);
    const done = withResult(step.state, step.action, "bakery changed");
    assert.match(shown(done), /bakery changed/);
  });

  it("where it is on already, there is no a", () => {
    const state = knowing(PREVIEW, after(isOn, ...TO_BAKERY, "c"));
    assert.match(
      shown(state),
      /Portmates does this once a day for bakery\. With y, it does it now/,
    );
    assert.doesNotMatch(shown(state), /a always/);
    assert.equal(actionOf(state, "a"), null);
    assert.ok(actionOf(state, "y"));
  });

  it("with nothing that can go, a still turns it on", () => {
    const state = knowing({ ...none, staying: PREVIEW.staying });
    assert.match(
      shown(state),
      /Nothing of bakery can go now\.\n\n {2}▲ gift-cards stays: a program/,
    );
    assert.match(shown(state), /\n {2}a always, for bakery {3}f only/);
    assert.equal(actionOf(state, "y"), null);
    assert.ok(actionOf(state, "a"));
  });

  it("reads well for one worktree, a fresh one, and only branches", () => {
    const [first] = PREVIEW.worktrees;
    assert.ok(first);
    const one = shown(knowing({ ...none, worktrees: [{ ...first, files: [".env.local"] }] }));
    assert.match(one, /Clean up 1 finished worktree of bakery\?/);
    assert.match(one, /268 MB +its \.env\.local is kept/);
    assert.match(
      one,
      /Its work is in main, nothing in it is unsaved, and it wasn’t used for 2 days/,
    );
    assert.match(one, /You can bring it back for 7 days/);
    const fresh = shown(knowing({ ...none, worktrees: [{ ...first, isFresh: true }] }));
    assert.match(fresh, /Its work is in main, and nothing in it is unsaved\.\n/);
    const branches = shown(knowing({ ...none, branches: PREVIEW.branches.slice(0, 2) }));
    assert.match(branches, /Clean up 2 local branches of bakery\?/);
    assert.match(branches, /Their work is in main\. You can bring each one back/);
  });

  it("goes away when one isn't finished any more, or clean-up was turned on elsewhere", () => {
    assert.ok(withStatus(known, structuredClone(families)).question);
    const [gone] = questionOf(known).finished;
    const fewer = new Map([...(families.finished ?? [])].filter(([name]) => name !== gone?.name));
    for (const read of [{ ...families, finished: fewer }, isOn]) {
      const state = withStatus(known, read);
      assert.equal(state.question, null);
      assert.equal(actionOf(state, "y"), null);
      assert.ok(state.message);
    }
  });

  it("what is found counts only for the question that it is about", () => {
    const again = then(asked, "esc", "c");
    assert.equal(withPreview(again, questionOf(asked), PREVIEW).question, again.question);
    const closed = then(asked, "esc");
    assert.equal(withPreview(closed, questionOf(asked), PREVIEW), closed);
  });

  it("isn't answered by letters that arrive together", () => {
    for (const letter of ["y", "a", "f"]) {
      const together = pressAll(after(families, ...TO_BAKERY), ["c", letter].map(key));
      assert.deepEqual(together.actions ?? [], [], letter);
    }
  });

  it("fits, whatever is in the names", () => {
    const strange = `\x1b[2J日本${"語".repeat(60)}\u202e\n`;
    const worst: Preview = {
      worktrees: Array.from({ length: 60 }, (_, i) => ({
        ...{ dir: `/${i}`, name: `${strange}${i}`, size: 1e12, isFresh: false },
        files: [`${strange}/a`, `${strange}/b`],
      })),
      staying: [{ name: strange, why: strange }],
      branches: [{ name: strange, commit: "1" }],
      main: strange,
    };
    for (const [what, preview] of Object.entries({ PREVIEW, none, worst, strange })) {
      assertFits(knowing(preview), what);
    }
    assertFits(asked, "not known yet");
  });

  it("says where the files are that are kept", () => {
    assert.equal(whatIsIn([]), "");
    assert.equal(whatIsIn(["data"]), "data");
    assert.equal(
      whatIsIn(["data", "a/.convex", "a/.wrangler", "b/c/dist"]),
      ".convex and .wrangler in a, dist in b/c, and data at the top",
    );
    assert.doesNotMatch(whatIsIn(["a\x1b[2J/b\n"]), /\p{Cc}/u);
  });
});

describe("the list after a clean-up", () => {
  const { cleanUps } = cleaned;
  assert.ok(cleanUps);

  it("says what went and who needs a person, as in docs/dashboard.md", () => {
    assert.deepEqual(lines(after(cleaned, ...TO_BAKERY), 100, 34), example(48));
  });

  it("says what went for a day, and what needs a person for as long as it does", () => {
    const at = cleanUps.reports.map((report) => ({ ...report, at: report.at - 24 * 3600_000 }));
    const later = shown(after({ ...cleaned, cleanUps: { ...cleanUps, reports: at } }));
    assert.doesNotMatch(later, /Cleaned up/);
    assert.match(later, /▲ 3 worktrees need you {3}v look at them/);
  });

  it("says that it had a problem", () => {
    const reports = cleanUps.reports.map((report) => ({
      ...report,
      needs: [],
      problems: report.name === "bakery" ? ["The remote of bakery didn’t answer."] : [],
    }));
    const read = { ...cleaned, cleanUps: { kept: [], reports } };
    assert.match(shown(after(read, ...TO_BAKERY)), /▲ Clean-up had a problem {3}v look at it/);
    assert.match(shown(after(read, ...TO_BAKERY)), /Once a day\. Last time .*, with a problem/);
    assert.match(shown(after(read, "v")), /▲ The remote of bakery didn’t answer\./);
  });

  it("has no v without anything to show", () => {
    const state = after(families);
    assert.equal(then(state, "v").cleaning ?? null, null);
    assert.doesNotMatch(shown(state), /\bv /);
  });

  it("fits", () => assertFits(after(cleaned, ...TO_BAKERY), "the list"));
});

describe("the screen about clean-up", () => {
  const at = (...keys: string[]) => after(cleaned, "v", ...keys);
  const kindOf = (state: State, name: string) => actionOf(state, name)?.kind ?? null;

  it("looks as in docs/dashboard.md", () => {
    assert.deepEqual(lines(at("j")), example(53));
    assert.deepEqual(lines(at("j", "j", "x")).slice(-10), example(54));
    assert.deepEqual(lines(at("j", "j", "j")), example(55));
  });

  it("each kind of row has its keys", () => {
    const keys = ["c", "o", "n", "r"];
    const does = (state: State) => keys.map((name) => kindOf(state, name));
    // Its branch has commits that aren't in main.
    assert.deepEqual(does(at()), ["keepAndClean", "showFolder", "stopAsking", null]);
    // Programs were left running in it.
    assert.deepEqual(does(at("j", "j")), [null, "showFolder", "stopAsking", null]);
    // Cleaned up, with files of its own, without, and branches.
    assert.deepEqual(does(at("j", "j", "j")), [null, "showFolder", null, "bringBack"]);
    assert.deepEqual(does(at("j", "j", "j", "j")), [null, null, null, "bringBack"]);
    assert.deepEqual(does(at(..."jjjjjj")), [null, null, null, "bringBack"]);
  });

  it("x always asks first", () => {
    for (const [keys, kind] of [
      ["jj", "stopAndClean"],
      ["jjj", "dropKept"],
      ["jjjjjj", "dropKept"],
    ] as const) {
      const step = press(at(...keys), key("x"));
      assert.equal(step.action, null);
      assert.equal(step.state.question?.kind, kind);
      assert.equal(kindOf(step.state, "y"), kind);
      const back = then(step.state, "esc");
      assert.deepEqual([back.question, !!back.cleaning], [null, true]);
    }
    assert.equal(at("x").question, null, "nothing runs in this one");
  });

  it("commits on no branch would be lost, so c isn't there", () => {
    const loose = structuredClone(cleaned);
    const needs = loose.cleanUps?.reports.flatMap((report) => report.needs) ?? [];
    for (const one of needs) if (one.missing > 0) one.branch = null;
    const state = after(loose, "v");
    assert.equal(kindOf(state, "c"), null);
    assert.match(shown(state), /on no branch, so they would be lost.*git switch -c/s);
  });

  it("a row that is being changed can't be changed again", () => {
    const step = press(at("j", "j", "j"), key("r"));
    assert.equal(step.action?.kind, "bringBack");
    assert.match(shown(step.state), /One moment…/);
    for (const name of ["r", "x", "o"]) {
      assert.deepEqual([kindOf(step.state, name), then(step.state, name).question], [null, null]);
    }
  });

  it("the selection stays on its row, or near it when that is gone", () => {
    const state = at("j", "j", "j", "j");
    const { cleanUps } = cleaned;
    assert.ok(cleanUps);
    const without = (index: number) =>
      withStatus(state, {
        ...cleaned,
        cleanUps: { ...cleanUps, kept: cleanUps.kept.filter((_, i) => i !== index) },
      }).cleaning;
    assert.deepEqual(without(0), { selected: state.cleaning?.selected, index: 3 });
    assert.equal(without(1)?.index, 4);
    assert.notEqual(without(1)?.selected, state.cleaning?.selected);
  });

  it("its question goes away when that isn't so any more", () => {
    const stop = at("j", "j", "x");
    assert.ok(withStatus(stop, structuredClone(cleaned)).question);
    const fewer = structuredClone(cleaned);
    for (const { needs } of fewer.cleanUps?.reports ?? []) {
      for (const one of needs) one.programs.pop();
    }
    assert.equal(withStatus(stop, fewer).question, null);
  });

  it("v and esc go back, q quits, and letters that arrive together change nothing", () => {
    for (const name of ["v", "esc"]) assert.equal(then(at("j"), name).cleaning ?? null, null);
    assert.equal(kindOf(at(), "q"), "quit");
    for (const letters of ["c", "n", "r", "xy"]) {
      for (const keys of ["", "jj", "jjj"]) {
        const { actions } = pressAll(at(...keys), [...letters, "k"].map(key));
        assert.deepEqual(actions ?? [], [], letters);
      }
    }
  });

  it("says so when nothing is left", () => {
    const state = withStatus(at(), { ...cleaned, cleanUps: { reports: [], kept: [] } });
    assert.match(shown(state), /Nothing was cleaned up in the last 7 days\./);
    for (const name of ["c", "x", "o", "n", "r", "j", "k"]) assert.equal(kindOf(state, name), null);
  });

  it("fits, whatever is in the names", () => {
    const strange = structuredClone(cleaned);
    const text = `\x1b[2J日本${"語".repeat(60)}\u202e\n`;
    for (const report of strange.cleanUps?.reports ?? []) {
      Object.assign(report, { name: text, problems: [text] });
      for (const needs of report.needs) {
        Object.assign(needs, { name: text, dir: `/${text}`, branch: text, main: text });
        for (const file of needs.unsaved) file.path = text;
        for (const program of needs.programs) program.name = text;
      }
    }
    for (const item of strange.cleanUps?.kept ?? []) {
      item.main = text;
      if (item.kind === "worktree") Object.assign(item, { name: text, own: [text], isIn: text });
    }
    for (const read of [cleaned, strange]) {
      for (let i = 0; i < 7; i++) {
        const state = after(read, "v", ..."j".repeat(i));
        assertFits(state, `row ${i}`);
        assertFits(then(state, "x"), `the question of row ${i}`);
      }
    }
  });
});

describe("clean-up in the setup", () => {
  const main = (read: DashboardStatus): DashboardStatus => ({
    ...read,
    projects: read.projects.map((one) =>
      one.checkout.name === "bakery" ? { ...one, isMain: true as const } : one,
    ),
  });

  it("c chooses it for a project, and enter saves it", () => {
    const state = inSetup(after(main(families), ...TO_BAKERY), SCRIPTS);
    assert.match(shown(state), /c clean up finished ones/);
    const step = press(then(state, "c"), key("enter"));
    assert.ok(step.action?.kind === "saveSetup");
    assert.equal(step.action.choice.cleansUp, true);
    const off = inSetup(after(main(isOn), ...TO_BAKERY), SCRIPTS);
    assert.match(shown(off), /c don’t clean up/);
  });

  it("isn't there for a worktree", () => {
    const state = inSetup(after(main(families), ...TO_BAKERY, "right", "j"), SCRIPTS);
    assert.doesNotMatch(shown(state), /c clean up/);
    assert.deepEqual(then(state, "c").setup, state.setup);
  });
});

describe("in the terminal", () => {
  const opening = async (dashboard: ReturnType<typeof open>) => {
    const { screen, type } = dashboard;
    await until("the list", () => screen.text().includes("bakery"), screen);
    for (const letter of TO_BAKERY) type(letter);
    await dashboard.shows(/c clean up 5 finished/);
    type("c");
  };

  it("the look doesn't hold up the question, and ends with it", async (t) => {
    let answer: (preview: Preview) => void = () => {};
    const signals: AbortSignal[] = [];
    const actions: CleanUpAction[] = [];
    const dashboard = open(t, {
      status: families,
      previewCleanUp: (_question, signal) => {
        signals.push(signal);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      cleanUp: async (action) => {
        actions.push(action);
        return ["Cleaned up 4 worktrees."];
      },
    });
    dashboard.resize(100, 34);
    const { screen, type } = dashboard;
    await opening(dashboard);
    await dashboard.shows(/Looking at what is in them/);
    type("\x1b");
    await until("the end of the look", () => signals[0]?.aborted === true, screen);
    type("c");
    await until("another look", () => signals.length === 2, screen);
    answer(PREVIEW);
    await dashboard.shows(/y clean up now/);
    type("y");
    await dashboard.shows(/Cleaned up 4 worktrees\./);
    assert.deepEqual([actions.length, actions[0]?.kind, signals.length], [1, "cleanUp", 2]);
  });

  it("one that fails says why", async (t) => {
    const dashboard = open(t, {
      status: families,
      previewCleanUp: async () => {
        throw new PortmatesError("There is no git repository.");
      },
    });
    dashboard.resize(100, 34);
    await opening(dashboard);
    await dashboard.shows(/It can’t be told what would go: There is no git repository/);
  });
});
