// Installing the packages of worktrees: the question, the choice in the setup, and the state.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askInstall } from "../../src/dashboard/install.ts";
import type { SavedChoice } from "../../src/dashboard/setup.ts";
import { type State, withResult, withSetup, withStatus } from "../../src/dashboard/state.ts";
import { InstallFirst } from "../../src/dashboard.ts";
import type { ProjectStatus, Status } from "../../src/types.ts";
import {
  accounting,
  after,
  example,
  forWorktrees,
  inSetup,
  key,
  LOCAL_SCRIPTS,
  lines,
  NOW,
  open,
  press,
  project,
  ranBefore,
  status,
  until,
} from "./helpers.ts";

const INSTALL = ["bun", "install", "--frozen-lockfile"];
const FIX = "shop-party-supplies-acec8e";
const shown = (state: State, columns = 100, rows = 24) => lines(state, columns, rows).join("\n");

const chosen = (read: Status): Status => ({
  ...read,
  projects: read.projects.map((each) =>
    each.checkout.name === "shop"
      ? { ...each, checkout: { ...each.checkout, installInWorktrees: true } }
      : each,
  ),
});

/** The worktree of shop installs for this long. */
function installing(isChosen = true): Status {
  const read = forWorktrees("dev:local");
  const [main, tree] = read.projects as [ProjectStatus, ProjectStatus];
  const { start: _, ...rest } = project(FIX, { of: "shop", state: "installing", age: 11_000 });
  const run = {
    ...(rest.checkout.run ?? { pid: 1, startedAt: 1 }),
    background: true,
    install: {
      command: INSTALL,
      dir: tree.checkout.dir,
      startedAt: NOW - 11_000,
      next: { command: ["bun", "run", "dev:local"], cwd: tree.checkout.dir },
    },
  };
  const { usage: __, ...unmeasured } = rest;
  const now = { ...unmeasured, hasOutput: true, checkout: { ...rest.checkout, run } };
  const all = status([accounting, now, main]);
  return isChosen ? chosen(all) : all;
}

const setupOf = (read: Status, install: string[] | null, ...keys: string[]): State =>
  keys.reduce(
    (now, name) => press(now, key(name)).state,
    withSetup(press(after(read), key("e")).state, LOCAL_SCRIPTS, install),
  );
const saved = (state: State): SavedChoice => {
  const { action } = press(state, key("enter"));
  if (action?.kind !== "saveSetup") throw new Error("Nothing is saved");
  return action.choice;
};

const FIRST = new InstallFirst(FIX, "It was not started.\nRun this first:", "bun install", {
  command: INSTALL,
  dir: null,
  isUnfinished: false,
  main: "shop",
});

describe("the packages of worktrees", () => {
  it("look as in the examples", () => {
    const read = forWorktrees("dev:local");
    const begun = press(after(read, "right", "j"), key("enter"));
    assert.ok(begun.action);
    const asked = askInstall(begun.state, begun.action, FIRST.install);
    assert.ok(asked);
    assert.deepEqual(lines(asked), example(47));
    assert.deepEqual(lines(after(installing(), "j")), example(48));
    assert.deepEqual(lines(setupOf(read, INSTALL, "i")), example(49));
  });

  it("i chooses it in the setup of a main checkout", () => {
    const read = forWorktrees("dev:local");
    assert.equal(saved(setupOf(read, INSTALL)).installs, false);
    assert.equal(saved(setupOf(read, INSTALL, "i")).installs, true);
    assert.equal(saved(setupOf(read, INSTALL, "i", "i")).installs, false);
    assert.equal(saved(setupOf(chosen(read), INSTALL)).installs, true);
    assert.equal(saved(setupOf(chosen(read), INSTALL, "i")).installs, false);
    // Nothing says what to install, so it can only be taken back.
    assert.equal(saved(setupOf(read, null, "i")).installs, undefined);
    assert.equal(saved(setupOf(chosen(read), null, "i")).installs, false);
    assert.doesNotMatch(shown(setupOf(read, null)), /Packages| i /);
    assert.match(shown(setupOf(read, INSTALL)), /Packages of worktrees +Not installed +bun inst/);
    assert.match(
      shown(setupOf(read, INSTALL, "j", "j")),
      / w not in worktrees\s+i install in worktrees/,
    );
    const tree = inSetup(after(read, "right", "j"), LOCAL_SCRIPTS, "i");
    assert.equal(saved(tree).installs, undefined, "a worktree has nothing to choose there");
    // Somebody chose it elsewhere meanwhile.
    assert.equal(withStatus(setupOf(read, INSTALL), chosen(read)).setup, null);
  });

  it("fit in every size, and the setup keeps its keys", () => {
    for (const columns of [40, 47, 59, 60, 79, 80, 100, 133]) {
      for (const rows of [10, 13, 16, 20, 24, 50]) {
        const setup = setupOf(forWorktrees("dev:local"), INSTALL, "i");
        for (const state of [setup, after(installing(), "j"), after(installing(), "j", "x")]) {
          const all = lines(state, columns, rows);
          assert.equal(all.length, rows, `${columns} × ${rows}`);
          assert.ok(
            all.every((each) => each.length <= columns),
            `${columns} × ${rows}`,
          );
        }
        assert.match(shown(setup, columns, rows), /esc cancel/);
      }
    }
  });

  it("a project that installs counts as running, and can only be stopped", () => {
    const state = after(installing(), "j");
    const all = shown(state);
    assert.match(all, /› ◌ shop-party-supplies-acec8e +3000 +Installing +11s\n/);
    assert.match(all, /Installs its packages first, as chosen for shop’s worktrees\./);
    assert.doesNotMatch(all, /open window|start it|setup|localhost[^\n]*party/);
    for (const name of ["enter", "e", "u", "m"]) {
      assert.equal(press(state, key(name)).action, null, name);
    }
    assert.match(shown(after(installing(false), "j")), /Installs its packages first\.\n/);
    const { action } = press(press(state, key("x")).state, key("y"));
    assert.equal(action?.kind, "stopProject");
  });

  it("asks after a start that needs them, and each answer does what it says", async (t) => {
    for (const [answer, given] of [
      ["y", "once"],
      ["a", "always"],
    ] as const) {
      const calls: unknown[] = [];
      const read = forWorktrees("dev:local");
      const dashboard = open(t, {
        status: read,
        async startProject({ name }, _start, install) {
          calls.push([name, install]);
          if (!install) throw FIRST;
          dashboard.status = installing(install === "always");
        },
      });
      await dashboard.shows(/shop {2}2 worktrees/);
      for (const name of ["\x1b[C", "j", "\r"]) dashboard.type(name);
      await dashboard.shows(/Install the packages of shop-party-supplies-acec8e\?/);
      await dashboard.shows(/^ {2}bun install --frozen-lockfile$/m);
      await dashboard.shows(
        /y install and start {3}a always do that for shop’s worktrees {3}esc don’t/,
      );
      for (const other of ["\r", "x", "Y"]) dashboard.type(other);
      dashboard.type(answer);
      await until("the start", () => calls.length === 2, dashboard.screen);
      assert.deepEqual(calls, [
        [FIX, undefined],
        [FIX, given],
      ]);
      await dashboard.shows(/◌ shop-party-supplies-acec8e[^\n]*Installing/);
      await dashboard.shows(/Installing the packages of shop-party[^\n]* It starts after that/);
    }
  });

  it("esc starts nothing, and nothing pops up over what was opened since", () => {
    const begun = press(after(forWorktrees("dev:local"), "right", "j"), key("enter"));
    assert.equal(begun.action?.kind, "start");
    // The plain message is what is left then.
    const elsewhere = press(begun.state, key("/")).state;
    if (!begun.action) return;
    const told = withResult(elsewhere, begun.action, FIRST.reason, FIRST.command);
    assert.equal(told.question, null);
  });

  it("without a registered main checkout there is no always", async (t) => {
    const dashboard = open(t, {
      status: status([ranBefore("shop")]),
      async startProject() {
        const install = { ...FIRST.install, main: null, isUnfinished: true };
        throw new InstallFirst("shop", "It was not started.", "npm ci", install);
      },
    });
    await dashboard.shows(/shop/);
    dashboard.type("\r");
    await dashboard.shows(/Only a part of them is there[\s\S]*y install and start {3}esc don’t/);
    dashboard.type("a");
    dashboard.type("\x1b");
    await dashboard.shows(/enter start/);
    assert.deepEqual(dashboard.calls, []);
  });
});
