import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Action,
  actionIds,
  choices,
  groups,
  initialState,
  isBeingStarted,
  isRestarting,
  isStopping,
  type State,
  selectedRow,
  withReadBegun,
  withResult,
  withSetup,
  withStatus,
} from "../../src/dashboard/state.ts";
import type { Checkout, PlainLocalhost, ProjectStatus, Setup, Status } from "../../src/types.ts";
import {
  accounting,
  after,
  atLogin,
  backAtLogin,
  bakery,
  bakeryWorktrees,
  bothChosen,
  CONVEX,
  evening,
  everyday,
  families,
  forWorktrees,
  gallery,
  HOME,
  held,
  heldBy,
  idle,
  idleStopped,
  inSetup,
  keptOn,
  key,
  LOCAL_SCRIPTS,
  manyWorktrees,
  outside,
  press,
  pressAll,
  program,
  project,
  ranBefore,
  restarted,
  restarting,
  SCRIPTS,
  shop,
  shopFailed,
  shopStopped,
  showing,
  status,
  TO_BAKERY,
  travel,
  unused,
  withGone,
  withProject,
  wrongPort,
  wrongWith,
} from "./helpers.ts";

const selected = (state: State): string | null => {
  const row = selectedRow(state);
  if (!row) return null;
  if (row.kind === "family") return `worktrees of ${row.family.name}`;
  return row.kind === "program" ? `program ${row.program.pid}` : row.project.checkout.name;
};

const again = ({ checkout }: ProjectStatus, run: Checkout["run"]): ProjectStatus => ({
  checkout: { ...checkout, run },
  state: "ready",
});

describe("choosing", () => {
  it("moves with arrows and letters, and stops at the ends", () => {
    assert.equal(selected(after(everyday)), "accounting");
    assert.equal(selected(after(everyday, "down", "j")), "travel");
    assert.equal(selected(after(everyday, ..."jjjjj", "down")), "bakery");
    assert.equal(selected(after(everyday, "down", "k", "up", "up")), "accounting");
    assert.equal(selected(after(status([]), "down", "up")), null);
  });

  it("stays on the same project when the list changes around it", () => {
    const state = after(everyday, "down");
    const changed = withStatus(state, status([project("new"), travel, shop]));
    assert.equal(selected(changed), "shop");
    assert.equal(selected(press(changed, key("up")).state), "travel");
  });

  it("goes to the one that took its place when it is gone", () => {
    const state = after(everyday, "down");
    assert.equal(selected(withStatus(state, status([accounting, travel]))), "travel");
    assert.equal(selected(withStatus(state, status([accounting]))), "accounting");
    assert.equal(selected(withStatus(state, status([]))), null);
  });

  it("begins on the first running project, or else on the one that was used last", () => {
    assert.equal(selected(after(idle)), "shop");
    assert.equal(selected(after(status([bakery, gallery], heldBy("travel")))), "bakery");
    assert.equal(selected(after(status([], heldBy("travel")))), "program 61217");
  });

  it("s goes through all stopped projects, and the selected one stays when they go", () => {
    const down = Array(12).fill("j");
    assert.equal(selected(after(idle, ...down)), "older-3", "the eighth");
    const all = after(idle, "s", ...down);
    assert.equal(selected(all), "older-7");
    const fewer = press(all, key("s")).state;
    assert.equal(selected(fewer), "older-7");
    assert.equal(selected(press(fewer, key("k")).state), "older-3");
    assert.equal(selected(["k", "j"].reduce((s, k) => press(s, key(k)).state, fewer)), "older-3");
  });
});

describe("search", () => {
  it("looks in all projects, and letters are only text", () => {
    const state = after(manyWorktrees, "/", ..."xyfuqs");
    assert.equal(state.search, "xyfuqs");
    assert.deepEqual([state.question, state.busy, state.showAll], [null, [], false]);
    assert.equal(
      selected(after(manyWorktrees, "/", ..."COMPARE")),
      "shop-compare-all-sizes-8bb141",
    );
  });

  it("selects a match, and keeps the selected one while it matches", () => {
    assert.equal(selected(after(manyWorktrees, "/", ..."par")), "shop-party-supplies-acec8e");
    const state = after(manyWorktrees, "/", ..."pa", "down", "r");
    assert.equal(selected(state), "shop-compare-all-sizes-8bb141");
  });

  it("goes on after a wrong letter is taken back", () => {
    const wrong = after(manyWorktrees, "/", ..."parz");
    assert.equal(selected(wrong), null);
    assert.equal(selected(press(wrong, key("backspace")).state), "shop-party-supplies-acec8e");
    assert.equal(after(manyWorktrees, "/", "backspace").search, "");
  });

  it("esc leaves it with the same project selected, also a stopped one", () => {
    const running = after(manyWorktrees, "/", ..."party", "esc");
    assert.deepEqual([running.search, running.showAll], [null, false]);
    assert.equal(selected(running), "shop-party-supplies-acec8e");
    const stopped = after(manyWorktrees, "/", ..."compare", "esc");
    assert.equal(stopped.showAll, false);
    assert.equal(selected(stopped), "shop-compare-all-sizes-8bb141");
    assert.equal(selected(after(idle, "/", ..."older-6", "esc")), "older-6", "not listed before");
  });

  it("enter opens or starts the match", () => {
    const open = press(after(manyWorktrees, "/", ..."party"), key("enter"));
    assert.equal(open.action?.kind, "open");
    assert.equal(press(after(manyWorktrees, "/", ..."compare"), key("enter")).action, null);
    assert.equal(press(after(idle, "/", ..."older-6"), key("enter")).action?.kind, "start");
  });

  it("pasted text goes in without its control characters", () => {
    const state = press(after(manyWorktrees, "/"), { kind: "paste", text: "par\r\n\x1b[A" }).state;
    assert.equal(state.search, "par[A");
  });
});

describe("stopping", () => {
  it("asks first, and only y, esc, n and ctrl-c do something then", () => {
    const asked = after(everyday, "down", "x");
    assert.equal(asked.question?.kind, "stopProject");
    for (const name of ["x", "enter", "down", "q", "/", "s", "u", "f", " ", "Y"]) {
      const step = press(asked, key(name));
      assert.deepEqual([step.state, step.action], [asked, null], name);
    }
    for (const name of ["esc", "n"]) {
      const step = press(asked, key(name));
      assert.deepEqual([step.state.question, step.action], [null, null], name);
    }
    assert.deepEqual(press(asked, key("ctrl-c")).action, { kind: "quit" });
    assert.deepEqual(press(asked, key("y")).action, {
      kind: "stopProject",
      checkout: shop.checkout,
    });
  });

  it("stops what the question named, not what is selected by then", () => {
    let state = after(everyday, "down", "x");
    // The list changes under it, and shop is no longer in the same place.
    state = withStatus(state, status([travel, project("other"), accounting, shop]));
    const { action } = press({ ...state, selected: "project other", index: 1 }, key("y"));
    assert.deepEqual(action, { kind: "stopProject", checkout: shop.checkout });
  });

  it("the question goes away when the run ended or is another one", () => {
    const asked = after(everyday, "down", "x");
    const { run } = shop.checkout;
    const pid = run?.pid ?? 0;
    const startedAt = run?.startedAt ?? 0;
    const changes: ProjectStatus[][] = [
      [accounting],
      [accounting, { checkout: { ...shop.checkout, run: null }, state: "stopped" }],
      [accounting, again(shop, { pid: pid + 1, startedAt })],
      [accounting, again(shop, { pid, startedAt: startedAt + 1 })],
    ];
    for (const projects of changes) {
      const state = withStatus(asked, status(projects));
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /shop .* nothing was stopped/);
      assert.equal(press(state, key("y")).action, null);
    }
    assert.ok(withStatus(asked, structuredClone(everyday)).question, "the same run");
  });

  it("the question about a program goes away when it is another one", () => {
    const asked = after(held, "down", "down", "x");
    assert.equal(asked.question?.kind, "stopProgram");
    const by = (changes: object) => status(held.projects, heldBy("travel", program(changes)));
    const changes: Status[] = [
      by({ pid: 61218 }),
      by({ startedAt: 5 }),
      status(held.projects, { kind: "proxy" }),
      { ...held, ports: [{ port: 3001, holder: heldBy("travel") }] },
    ];
    for (const changed of changes) {
      const state = withStatus(asked, changed);
      assert.equal(state.question, null);
      assert.equal(press(state, key("y")).action, null);
    }
    assert.ok(withStatus(asked, structuredClone(held)).question, "the same program");
  });

  it("pasted text never stops anything", () => {
    const paste = { kind: "paste", text: "xy" } as const;
    for (const state of [after(everyday), after(everyday, "x")]) {
      assert.deepEqual(press(state, paste), { state, action: null });
    }
  });

  it("a question can't be answered by keys that came with the one that asked it", () => {
    const pasted = pressAll(after(everyday), [..."xy"].map(key));
    assert.deepEqual(pasted.actions, []);
    assert.ok(pasted.state.question);
    assert.equal(pressAll(pasted.state, [key("y")]).actions.length, 1);
    assert.deepEqual(pressAll(pasted.state, ["esc", "x", "y"].map(key)).actions, []);
  });

  it("isn't offered twice, but is for a new run of the same project", () => {
    const state = after(everyday, "x", "y");
    assert.equal(press(state, key("x")).state.question, null);
    assert.equal(press(state, key("enter")).action, null);
    const restarted = again(accounting, { pid: 9, startedAt: 9 });
    const next = withStatus(state, status([restarted]));
    assert.ok(press(next, key("x")).state.question);
  });

  it("shows Stopping until a read after the end, or until it failed", () => {
    const state = after(everyday, "x", "y");
    const action = { kind: "stopProject", checkout: accounting.checkout } as const;
    const stopped = withResult(state, action, null);
    assert.equal(stopped.message?.text, "Stopped accounting.");
    assert.deepEqual(stopped.busy, actionIds(action));
    assert.deepEqual(withStatus(stopped, everyday).busy, actionIds(action), "an older read");
    assert.deepEqual(withStatus(stopped, everyday, actionIds(action)).busy, []);

    const failed = withResult(state, action, "It hangs.");
    assert.deepEqual(failed.message, { text: "It hangs.", error: true, of: action });
    assert.deepEqual(failed.busy, []);
  });
});

describe("the other keys", () => {
  it("enter opens the selected running project, once at a time", () => {
    const step = press(after(everyday, "down"), key("enter"));
    assert.deepEqual(step.action, { kind: "open", checkout: shop.checkout });
    assert.equal(press(step.state, key("enter")).action, null, "held down");
    const done = withResult(step.state, step.action ?? { kind: "quit" }, null);
    assert.equal(press(done, key("enter")).action?.kind, "open");
  });

  it("u sends plain localhost to a project, or gives that up", () => {
    const set = press(after(everyday, "down"), key("u")).action;
    assert.deepEqual(set, {
      kind: "setDefault",
      name: "shop",
      ports: [3000],
      from: ["accounting"],
    });
    const given = press(after(everyday), key("u")).action;
    assert.deepEqual(given, { kind: "setDefault", name: null, ports: [3000] });
  });

  it("u is about the ports of the selected project", () => {
    const salon = project("salon", {
      ports: [
        ["web", 3000, 42010],
        ["admin", 3001, 42011],
      ],
    });
    const pressed = (one: ProjectStatus, ...plainLocalhost: PlainLocalhost[]) =>
      press(after({ ...status([one]), plainLocalhost }), key("u")).action;
    const [web, admin] = [
      { port: 3000, name: "salon" },
      { port: 3001, name: "salon" },
    ];
    const take = { kind: "setDefault", name: "salon", ports: [3000, 3001] };
    const give = { kind: "setDefault", name: null };
    assert.deepEqual(pressed(salon), take);
    const one = pressed(salon, { port: 3000, name: "shop" }, admin);
    assert.deepEqual(one, { ...take, from: ["shop"] }, "only one of two");
    assert.deepEqual(pressed(salon, web, admin), { ...give, ports: [3000, 3001] });
    // Nothing answers there, so it can only be given up.
    const elsewhere = { expected: [3000, 3001], found: [5173], file: "/x/portmates.json" };
    const wrongPort = { ...elsewhere, config: "{}", shared: false, isGuess: false };
    const lost: ProjectStatus = { ...salon, state: "silent", wrongPort };
    assert.equal(pressed(lost), null);
    assert.deepEqual(pressed(lost, admin), { ...give, ports: [3001] });
  });

  it("f forgets a stopped project after asking, unless it started meanwhile", () => {
    const asked = after(everyday, ..."jjjj", "f");
    assert.deepEqual(press(asked, key("y")).action, { kind: "forget", checkout: bakery.checkout });
    const started = withStatus(asked, status([again(bakery, { pid: 1, startedAt: 1 })]));
    assert.equal(started.question, null);
    assert.match(started.message?.text ?? "", /nothing was forgotten/);
  });

  it("do nothing where they aren't offered", () => {
    const nothing = (state: State, ...names: string[]) => {
      for (const name of names) {
        const step = press(state, key(name));
        assert.deepEqual([step.state, step.action], [state, null], name);
      }
    };
    nothing(after(everyday), "f", "y", "n", "esc", "r", "c", "backspace", "o", "s", "page up");
    nothing(after(held, "down", "down"), "enter", "u", "f", "o");
    nothing(after(everyday, ..."jjj"), "u", "x", "o");
    nothing(after(status([project("new", { state: "stopped" })])), "enter", "u", "x", "o");
    nothing(after(everyday, ..."jj"), "enter");
    nothing(after(status([])), "enter", "u", "x", "f", "/", "s", "up");
    nothing(after(status([shop])), "s");
    nothing(initialState, "enter", "u", "x", "f", "/", "s", "down");
  });

  it("q and ctrl-c quit", () => {
    for (const name of ["q", "ctrl-c"]) {
      assert.deepEqual(press(after(everyday), key(name)).action, { kind: "quit" });
    }
    assert.equal(press(after(everyday, "/"), key("q")).action, null);
  });

  it("a message stays until the next key", () => {
    const action: Action = { kind: "setDefault", name: "gallery", ports: [3005] };
    const state = withResult(after(status([shop, gallery])), action, null);
    assert.equal(state.message?.text, "Plain localhost:3005 now goes to gallery.");
    assert.ok(withStatus(state, everyday).message);
    assert.equal(press(state, key("z")).state.message, null);
  });
});

describe("restarting", () => {
  const isShown = (state: State) => {
    const row = selectedRow(state);
    return row?.kind === "project" && isRestarting(state, row.project);
  };

  it("R restarts a running project at once, without a question", () => {
    const { state, action } = press(after(everyday, "down"), key("R"));
    assert.deepEqual(action, { kind: "restart", checkout: shop.checkout });
    assert.equal(state.question, null);
    assert.ok(isShown(state));
    assert.equal(press(state, key("R")).action, null, "once");
  });

  it("isn't there for what doesn't run through Portmates now, and r stays what it is", () => {
    const nothing = (state: State) => {
      const step = press(state, key("R"));
      assert.deepEqual([step.action, step.state.question], [null, null]);
      assert.equal(choices(state).restart, null);
    };
    nothing(after(idle));
    nothing(after(held, "down", "down"));
    nothing(after(restarting, "down"));
    assert.equal(press(after(everyday, "down", "o"), key("R")).action, null);
    assert.equal(press(after(everyday, "down"), key("r")).action, null);
    assert.equal(press(after(restarted), key("r")).action?.kind, "resume");
  });

  it("until it answers there is only x, o and what isn't about it", () => {
    const state = after(restarting, "down");
    const { stop, output, stopAll, ...others } = choices(state);
    const { checkout } = selectedProject(state);
    assert.deepEqual(stop, { kind: "stopProject", checkout });
    assert.equal(output, checkout);
    assert.equal(stopAll?.kind, "stopAll");
    for (const kind of ["open", "start", "setDefault", "setup", "autostart", "forget"] as const) {
      assert.equal(others[kind], null, kind);
    }
    assert.equal(press(state, key("enter")).action, null);
  });

  it("the question whether to stop it stays while its run goes and comes back", () => {
    const asked = after(restarting, "down", "x");
    assert.equal(asked.question?.kind, "stopProject");
    const back = withProject(restarting, {
      ...{ state: "starting", restartingSince: Date.now() },
      checkout: { ...shop.checkout, run: { pid: 4300, startedAt: Date.now(), background: true } },
    });
    assert.equal(withStatus(asked, back).question?.kind, "stopProject");
    assert.equal(withStatus(asked, everyday).question, null, "a restart that is over");
  });

  it("is shown until a read after the end, also when it failed", () => {
    const { state, action } = press(after(everyday, "down"), key("R"));
    assert.ok(action);
    for (const error of [null, "shop hasn’t ended after 15 seconds."]) {
      const ended = withResult(state, action, error);
      assert.ok(isShown(ended));
      assert.equal(isShown(withStatus(ended, everyday, actionIds(action))), false);
    }
  });

  it("isn't among pasted text", () => {
    const state = after(everyday, "down");
    assert.deepEqual(pressAll(state, [key("R"), key("x")]).actions, []);
    assert.deepEqual(press(state, { kind: "paste", text: "R" }).action, null);
  });
});

const selectedProject = (state: State): ProjectStatus => {
  const row = selectedRow(state);
  assert.ok(row?.kind === "project");
  return row.project;
};

describe("starting", () => {
  const { start } = gallery;
  const toBakery = [..."jjjj"];

  it("a command that ran before starts at once, and only once", () => {
    const step = press(after(everyday, ..."jjj"), key("enter"));
    assert.deepEqual(step.action, { kind: "start", checkout: gallery.checkout, start });
    for (const name of ["enter", "f", "x", "u"]) {
      assert.deepEqual(press(step.state, key(name)), { state: step.state, action: null }, name);
    }
    assert.equal(press(after(status([shopFailed])), key("enter")).action?.kind, "start");
  });

  it("a guess asks first, and only y starts it", () => {
    const asked = press(after(everyday, ...toBakery), key("enter"));
    assert.equal(asked.action, null);
    assert.equal(asked.state.question?.kind, "start");
    for (const name of ["enter", "x", "q", "down", " "]) {
      assert.deepEqual(press(asked.state, key(name)), { state: asked.state, action: null }, name);
    }
    assert.equal(press(asked.state, key("n")).state.question, null);
    assert.deepEqual(press(asked.state, key("y")).action, {
      kind: "start",
      checkout: bakery.checkout,
      start: bakery.start,
    });
  });

  it("the question goes away when what it named is no longer so", () => {
    const asked = after(status([bakery]), "enter");
    const guess = bakery.start ?? assert.fail();
    const changes: ProjectStatus[] = [
      { ...bakery, start: { ...guess, command: ["bun", "run", "start"] } },
      { ...bakery, start: { ...guess, cwd: "/elsewhere" } },
      { ...bakery, start: { ...guess, guessed: false } },
      { checkout: bakery.checkout, state: "stopped" },
      again(bakery, { pid: 1, startedAt: 1 }),
      { ...bakery, checkout: { ...bakery.checkout, dir: "/elsewhere" } },
    ];
    for (const changed of changes) {
      const state = withStatus(asked, status([changed]));
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /bakery .* nothing was started/);
      assert.equal(press(state, key("y")).action, null);
    }
    assert.ok(withStatus(asked, status([structuredClone(bakery)])).question, "the same command");
  });

  it("pasted text starts nothing, marked or not", () => {
    for (const state of [after(idle), after(status([bakery]), "enter")]) {
      assert.deepEqual(press(state, { kind: "paste", text: "y\r" }), { state, action: null });
    }
    assert.deepEqual(pressAll(after(idle), ["l", "s", "enter"].map(key)).actions, []);
    assert.deepEqual(pressAll(after(status([bakery])), ["enter", "y"].map(key)).actions, []);
    assert.deepEqual(pressAll(after(idle, "/"), ["o", "enter"].map(key)).actions, []);
    assert.equal(pressAll(after(idle), ["enter", "enter"].map(key)).actions.length, 1);
  });

  it("the selection stays on it while it moves to the running ones", () => {
    const step = press(after(status([accounting, bakery, shopStopped]), "j", "j"), key("enter"));
    const action = step.action ?? assert.fail();
    const started = withResult(step.state, action, null);
    assert.equal(
      started.message?.text,
      "Started shop in the background. It keeps running when you quit.",
    );
    const read = status([accounting, { ...shop, state: "starting" }, bakery]);
    const next = withStatus(started, read, actionIds(action));
    assert.equal(selected(next), "shop");
    assert.equal(press(next, key("enter")).action, null, "it doesn't answer yet");
    assert.ok(press(next, key("x")).state.question);
  });

  it("one that failed can be started again", () => {
    const step = press(after(idle), key("enter"));
    const state = withResult(step.state, step.action ?? assert.fail(), "It ended at once.");
    assert.equal(state.message?.text, "It ended at once.");
    assert.equal(state.message.error, true);
    assert.equal(press(state, key("enter")).action?.kind, "start");
  });
});

describe("output", () => {
  const printing = status([{ ...shop, hasOutput: true }, ranBefore("older")]);
  const numbered = (count: number) => Array.from({ length: count }, (_, i) => `${i}\n`).join("");

  it("o opens it and closes it again, as esc does", () => {
    const open = after(printing, "o");
    assert.equal(open.output?.checkout.name, "shop");
    for (const name of ["o", "esc"]) assert.equal(press(open, key(name)).state.output, null);
    for (const name of ["q", "ctrl-c"]) {
      assert.deepEqual(press(open, key(name)).action, { kind: "quit" });
    }
  });

  it("the other keys do nothing in it", () => {
    const open = showing(after(printing, "o"), numbered(100));
    for (const name of ["x", "y", "f", "u", "s", "/", "enter"]) {
      assert.deepEqual(press(open, key(name)), { state: open, action: null }, name);
    }
    const paste = { kind: "paste", text: "q" } as const;
    assert.deepEqual(press(open, paste), { state: open, action: null });
  });

  it("stays open when the project ends or is gone", () => {
    const open = after(printing, "o");
    assert.ok(withStatus(open, status([])).output);
  });
});

describe("worktrees", () => {
  const names = (state: State) =>
    groups(state).map(({ rows }) =>
      rows.map((row) => {
        if (row.kind === "family") return `worktrees of ${row.family.name}`;
        return row.kind === "project" ? (row.below ?? row.project.checkout.name) : "";
      }),
    );
  const old = (name: string, of?: string) => ranBefore(name, of === undefined ? {} : { of });

  it("stand below their project, where the first of them would", () => {
    const read = status([
      project("shop-a", { of: "shop" }),
      old("solo"),
      old("bakery-new", "bakery"),
      old("blog"),
      old("bakery-old", "bakery"),
      old("bakery"),
      old("shop"),
    ]);
    assert.deepEqual(names(after(read, "s")), [["shop-a"], ["solo", "bakery", "blog", "shop"]]);
    assert.deepEqual(names(after(read, "j", "j", "right")), [
      ["shop-a"],
      ["solo", "bakery", "new", "old", "blog", "shop"],
    ]);
  });

  it("have a line of their own when their project has none among the stopped ones", () => {
    const family = (...others: ProjectStatus[]) =>
      after(status([...others, old("bakery-new", "bakery"), old("bakery-old", "bakery")]));
    const isGone = project("bakery", { state: "stopped", gone: true });
    for (const [state, where] of [
      [family(project("bakery")), "it runs"],
      [family(shop), "it isn't registered"],
      [family(shop, isGone), "its folder is gone"],
    ] as const) {
      assert.deepEqual(names(state).at(-1), ["worktrees of bakery"], where);
      const open = press(press(state, key("j")).state, key("right")).state;
      assert.deepEqual(names(open).at(-1), ["worktrees of bakery", "new", "old"], where);
    }
  });

  it("those that run stay as they are, and aren't among the folded ones", () => {
    const read = status([project("bakery"), project("bakery-new", { of: "bakery" })]);
    assert.deepEqual(names(after(read)), [["bakery", "new"]]);
    const one = status([...read.projects, old("bakery-old", "bakery")]);
    assert.deepEqual(names(after(one)), [["bakery", "new"], ["worktrees of bakery"]]);
    assert.equal(
      press(after(one), key("right")).state.unfolded.length,
      0,
      "not from a running one",
    );
  });

  it("the ones whose folder is gone aren't among them", () => {
    assert.deepEqual(names(after(withGone)), [["bakery"], ["shop", "accounting"]]);
  });

  it("→ opens them and ← folds them, also from one of them", () => {
    const main = after(families, ...TO_BAKERY);
    assert.equal(selected(main), "bakery");
    assert.equal(press(main, key("left")).state, main, "it is folded");
    const open = press(main, key("right")).state;
    assert.equal(selected(open), "bakery");
    assert.equal(names(open)[1]?.length, 8 + 6);
    assert.equal(press(open, key("right")).state, open, "it is open");
    const last = pressAll(open, Array(6).fill(key("down"))).state;
    assert.equal(selected(last), "bakery-gift-cards");
    const folded = press(last, key("left")).state;
    assert.equal(selected(folded), "bakery");
    assert.deepEqual(names(folded), names(main));
    // The line of a family without its project does the same.
    const tickets = pressAll(after(families), ["j", "j", "right", "j", "j"].map(key)).state;
    assert.equal(selected(tickets), "tickets-b");
    assert.equal(selected(press(tickets, key("left")).state), "worktrees of tickets");
  });

  it("each family opens by itself, and stays open", () => {
    const both = pressAll(
      after(families, "j", "j", "right"),
      [...Array(9).fill("j"), "right"].map(key),
    ).state;
    assert.equal(selected(both), "travel");
    assert.equal(names(both)[1]?.length, 8 + 8 + 2);
    assert.deepEqual(names(withStatus(both, families)), names(both));
    assert.deepEqual(names(pressAll(both, [key("s"), key("s")]).state), names(both));
  });

  it("the line of a family only opens and folds", () => {
    const state = after(families, "j", "j");
    assert.equal(selected(state), "worktrees of tickets");
    for (const name of ["enter", "x", "f", "e", "o", "u", "l", "i"]) {
      assert.deepEqual(press(state, key(name)), { state, action: null }, name);
    }
  });

  it("the selection stays with the family when its project starts, stops or goes", () => {
    const worktrees = [old("bakery-new", "bakery"), old("bakery-old", "bakery")];
    const stopped = status([shop, old("gallery"), old("bakery"), ...worktrees]);
    const running = status([shop, project("bakery"), old("gallery"), ...worktrees]);
    const line = after(running, "j", "j", "j");
    assert.equal(selected(line), "worktrees of bakery");
    assert.equal(selected(withStatus(line, stopped)), "bakery");
    const main = after(stopped, "j", "j");
    assert.equal(selected(main), "bakery");
    assert.equal(selected(withStatus(main, running)), "bakery", "the project, where it is now");
    // An open family stays open when its line becomes another one.
    const open = press(line, key("right")).state;
    assert.deepEqual(names(withStatus(open, stopped)).at(-1), ["gallery", "bakery", "new", "old"]);
  });

  it("the selection stays on a worktree that starts, and on one that stops", () => {
    const worktrees = [old("bakery-new", "bakery"), old("bakery-old", "bakery")];
    const before = status([old("bakery"), ...worktrees]);
    const state = after(before, "right", "j", "j");
    assert.equal(selected(state), "bakery-old");
    const runs = withProject(before, project("bakery-old", { of: "bakery" }));
    const started = withStatus(state, runs);
    assert.deepEqual([selected(started), names(started)[0]], ["bakery-old", ["bakery-old"]]);
    const folded = { ...started, unfolded: [] };
    const stopped = withStatus(folded, before);
    assert.equal(selected(stopped), "bakery-old");
    assert.deepEqual(names(stopped), [["bakery", "old"]], "it is in sight, the other isn't");
    // It goes back into the fold once another row is selected.
    const left = press(stopped, key("k")).state;
    assert.deepEqual([selected(left), names(left)], ["bakery", [["bakery"]]]);
  });

  it("the last one goes, and the selection is on what took its place", () => {
    const read = status([shop, old("bakery-new", "bakery")]);
    const state = after(read, "j");
    assert.equal(selected(state), "worktrees of bakery");
    assert.equal(selected(withStatus(state, status([shop, old("gallery")]))), "gallery");
    assert.equal(selected(withStatus(state, status([shop]))), "shop");
  });

  it("the search finds each of them, folded or not, and leaving it keeps it in sight", () => {
    const found = after(families, "/", ..."gift");
    assert.deepEqual(names(found), [["bakery-gift-cards"]]);
    assert.equal(press(found, key("right")).state, found, "nothing to open there");
    const left = press(found, key("esc")).state;
    assert.equal(selected(left), "bakery-gift-cards");
    assert.ok(names(left)[1]?.includes("gift-cards"));
    assert.ok(!names(left)[1]?.includes("order-form-82a02d"));
    assert.equal(press(left, key("right")).state.unfolded.length, 1, "→ shows the others");
    assert.equal(selected(press(left, key("left")).state), "bakery");
  });

  it("one that starts at login stays in sight", () => {
    const login = ranBefore("bakery-old", { of: "bakery", autostart: true });
    const others = Array.from({ length: 9 }, (_, i) => old(`other-${i}`));
    const read = status([shop, ...others, old("bakery"), old("bakery-new", "bakery"), login]);
    assert.deepEqual(names(after(read))[1]?.slice(-2), ["bakery", "old"]);
  });

  it("the eight families used last are listed, each used when any of it was", () => {
    const main = (name: string) => old(name);
    const read = status([
      shop,
      ...["a", "b", "c", "d", "e", "f", "g"].map(main),
      old("late-tree", "late"),
      old("late-other", "late"),
      ...["h", "i"].map(main),
      main("late"),
    ]);
    const state = after(read);
    assert.deepEqual(names(state)[1], ["a", "b", "c", "d", "e", "f", "g", "late"]);
    assert.deepEqual(names(press(state, key("s")).state)[1]?.slice(-3), ["late", "h", "i"]);
  });

  it("the selection begins on the one used last, also when its project is above it", () => {
    const read = status([ranBefore("bakery-new", { of: "bakery" }), bakery]);
    assert.equal(selected(after(read)), "bakery-new");
    assert.deepEqual(names(after(read)), [["bakery", "new"]]);
    assert.equal(selected(after(read, "up")), "bakery");
  });
});

describe("folders that are gone", () => {
  const asked = after(withGone, "c");
  const gone = withGone.projects.filter((one) => one.gone).map(({ checkout }) => checkout);

  it("can only be forgotten, all of them after a question", () => {
    const start = ranBefore("x").start ?? assert.fail();
    const state = after(status([{ ...ranBefore("lost"), start, gone: true }]), "s");
    for (const name of ["enter", "e", "c"]) {
      assert.deepEqual(press(state, key(name)), { state, action: null }, name);
    }
    const step = press(asked, key("y"));
    assert.deepEqual(step.action, { kind: "clear", checkouts: gone, finished: [] });
    assert.equal(press(step.state, key("c")).state.question, null, "not twice");
  });

  it("the question goes away when other folders are gone by then", () => {
    const back = withProject(withGone, {
      ...ranBefore("bakery-photo-group"),
      gone: false,
    } as never);
    const more = {
      ...withGone,
      projects: [...withGone.projects, project("lost", { state: "stopped", gone: true })],
    };
    for (const read of [back, more]) {
      const state = withStatus(asked, read);
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /nothing was forgotten/);
    }
    assert.ok(withStatus(asked, structuredClone(withGone)).question);
    const one = after(withGone, "s", "down", "down", "f");
    const here = withProject(withGone, { ...ranBefore("bakery-photo-grid"), gone: false } as never);
    assert.equal(withStatus(one, here).question, null, "also the one about a single project");
  });
});

describe("finished worktrees", () => {
  const finished = bakeryWorktrees.slice(1).map(({ checkout }) => checkout);
  const asked = after(families, "c");
  const without = (name: string) => ({
    ...families,
    finished: new Map([...(families.finished ?? [])].filter(([each]) => each !== name)),
  });

  it("c asks about all of them, folded or not, from rows of projects without any", () => {
    const question = { kind: "clear", checkouts: finished, finished };
    assert.deepEqual(asked.question, question);
    assert.deepEqual(after(families, ...TO_BAKERY, "k", "c").question, question);
    const step = press(asked, key("y"));
    assert.deepEqual(step.action, question);
    assert.equal(press(step.state, key("c")).state.question, null, "not twice");
    assert.equal(press(asked, key("esc")).state.question, null);
  });

  it("nothing is known at first, so nothing is offered", () => {
    const { finished: _, ...unknown } = families;
    const state = after(unknown);
    assert.equal(press(state, key("c")).state, state);
    assert.ok(press(withStatus(state, families), key("c")).state.question);
  });

  it("the list and the selection stay as they are when it is known", () => {
    const { finished: _, ...unknown } = families;
    const state = after(unknown, ...TO_BAKERY, "right", "j", "j");
    const known = withStatus(state, families);
    assert.deepEqual([selected(known), known.index], [selected(state), state.index]);
    const ids = (of: State) => groups(of).flatMap(({ rows }) => rows.map(({ id }) => id));
    assert.deepEqual(ids(known), ids(state));
  });

  it("one that runs, or whose folder is gone, isn't one of them", () => {
    const [first, second] = finished;
    assert.ok(first && second);
    const read = {
      ...families,
      projects: families.projects.map((each) => {
        if (each.checkout === first) return again(each, { pid: 9, startedAt: 9 });
        return each.checkout === second ? { ...each, gone: true as const } : each;
      }),
    };
    const { question } = after(read, "c");
    assert.ok(question?.kind === "clear");
    assert.deepEqual(question.finished, finished.slice(2));
    assert.deepEqual(question.checkouts, [...finished.slice(2), second]);
  });

  it("with folders that are gone it is one question about both", () => {
    const lost = project("lost", { state: "stopped", gone: true });
    const { question } = after({ ...families, projects: [...families.projects, lost] }, "c");
    assert.deepEqual(question, {
      kind: "clear",
      checkouts: [...finished, lost.checkout],
      finished,
    });
  });

  it("the question goes away when one of them is no longer finished", () => {
    const state = withStatus(asked, without(finished[2]?.name ?? ""));
    assert.equal(state.question, null);
    assert.match(state.message?.text ?? "", /nothing was forgotten/);
    assert.equal(press(state, key("y")).action, null);
    // It names what it is about, so another one that is finished by now changes nothing.
    const fewer = after(without(finished[2]?.name ?? ""), "c");
    assert.ok(withStatus(fewer, families).question);
  });

  it("says what was forgotten, and why some were kept", () => {
    const step = press(asked, key("y"));
    assert.ok(step.action);
    assert.equal(
      withResult(step.state, step.action, null).message?.text,
      "Forgot 5 finished worktrees. Their folders and branches are still there.",
    );
    const kept = "bakery-gift-cards was kept: it changed.";
    assert.deepEqual(withResult(step.state, step.action, kept).message?.text, kept);
  });

  it("isn't among pasted text", () => {
    assert.equal(pressAll(after(families), ["c", "y"].map(key)).state.question, null);
  });
});

describe("stopping all, and resuming", () => {
  const running = evening.projects.slice(0, 3).map(({ checkout }) => checkout);

  it("X asks when two or more run, and y stops those", () => {
    assert.equal(after(status([shop, bakery]), "X").question, null);
    const step = press(after(evening, "X"), key("y"));
    assert.deepEqual(step.action, { kind: "stopAll", checkouts: running });
    assert.equal(press(step.state, key("X")).state.question, null, "not twice");
    // One that is being stopped already isn't stopped again.
    assert.deepEqual(after(evening, "x", "y", "X").question, {
      kind: "stopAll",
      checkouts: running.slice(1),
    });
  });

  it("the question goes away when another set runs", () => {
    const asked = after(evening, "X");
    const { projects } = evening;
    const other = again(projects[0] ?? assert.fail(), { pid: 9, startedAt: 9 });
    const changes = [
      projects.slice(1),
      [project("new"), ...projects],
      [other, ...projects.slice(1)],
    ];
    for (const changed of changes) {
      const state = withStatus(asked, { ...evening, projects: changed });
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /nothing was stopped/);
    }
    assert.ok(withStatus(asked, structuredClone(evening)).question);
  });

  it("r starts what the list names, only while nothing runs", () => {
    const step = press(after(restarted), key("r"));
    const checkouts = restarted.projects
      .map(({ checkout }) => checkout)
      .filter(({ name }) => restarted.resume?.includes(name));
    assert.deepEqual(step.action, { kind: "resume", checkouts });
    assert.equal(step.state.busy.length, 3);
    assert.equal(press(step.state, key("r")).action, null, "not twice");
    const busy = { ...restarted, projects: [shop, ...restarted.projects] };
    assert.equal(press(after(busy), key("r")).action, null);
    assert.equal(press(after(restarted, "enter"), key("r")).action, null, "one is on its way");
  });

  it("pasted text does none of it, marked or not", () => {
    const keys = [..."rceX"];
    for (const read of [restarted, withGone, evening]) {
      const state = after(read, "down", "down");
      for (const each of keys) {
        assert.deepEqual(press(state, { kind: "paste", text: each }), { state, action: null });
      }
      const joined = pressAll(state, keys.map(key));
      assert.deepEqual(
        [joined.actions, joined.state.question, joined.state.setup],
        [[], null, null],
      );
    }
    assert.equal(pressAll(after(restarted), [key("r")]).actions.length, 1, "alone it does");
  });
});

describe("setup", () => {
  const [one] = bothChosen.projects;
  const chosen = one ?? assert.fail();
  const saved = (state: State) => {
    const { action } = press(state, key("enter"));
    if (action?.kind !== "saveSetup") throw new Error("Nothing is saved");
    const { start, extras } = action.choice;
    return { start, extras };
  };
  const names = (state: State) => state.setup?.choice?.rows.map(({ name }) => name);
  const plain = after(status([shopStopped]));

  it("each script is the main one, alongside, or neither", () => {
    const open = (...keys: string[]) => inSetup(plain, SCRIPTS, ...keys);
    assert.deepEqual(saved(open()), { start: "dev", extras: [] });
    assert.deepEqual(saved(open("j", " ")), { start: "dev", extras: ["dev:convex"] });
    assert.deepEqual(saved(open("j", " ", " ")), { start: "dev", extras: [] });
    assert.deepEqual(saved(open(" ")), { start: "dev", extras: [] }, "not on the main one");
    assert.deepEqual(saved(open("j", " ", "m")), { start: "dev:convex", extras: [] });
    assert.deepEqual(saved(open("j", "m", "k", " ")), { start: "dev:convex", extras: ["dev"] });
  });

  it("opens with what was chosen, and only enter saves", () => {
    const state = inSetup(after(bothChosen), SCRIPTS);
    assert.deepEqual(saved(state), { start: "dev", extras: ["dev:convex"] });
    const left = press(state, key("esc"));
    assert.deepEqual([left.state.setup, left.action], [null, null]);
    for (const name of ["q", "x", "r", "X", "/", "o"]) {
      assert.deepEqual(press(state, key(name)), { state, action: null }, name);
    }
    assert.equal(press(state, key("enter")).state.setup, null);
    // Until that was read, the old command isn't started.
    assert.equal(press(press(state, key("enter")).state, key("enter")).action, null);
  });

  it("a last command that isn't a script is the first row, and can stay the main one", () => {
    const command = ["bun", "run", "dev", "--port", "3000"];
    const read = (setup?: Setup) =>
      status([ranBefore("shop", { lastRun: { command }, ...(setup && { setup }) })]);
    const state = inSetup(after(read()), SCRIPTS, "j", "j", " ");
    assert.deepEqual(names(state)?.slice(0, 2), ["as last time", "dev"]);
    assert.deepEqual(saved(state), { start: undefined, extras: ["dev:convex"] });
    const [dev] = SCRIPTS;
    const start = { command: dev?.command ?? [], cwd: `${HOME}/Projects/shop` };
    const other = inSetup(after(read({ start, extras: [] })), SCRIPTS);
    assert.equal(names(other)?.[0], "as last time");
    assert.deepEqual(saved(other), { start: "dev", extras: [] });
    assert.deepEqual(saved(inSetup(after(read({ start, extras: [] })), SCRIPTS, "k", " ", "m")), {
      start: undefined,
      extras: [],
    });
  });

  it("a worktree begins without what its project starts alongside", () => {
    const worktree = ranBefore("shop-fix", { of: "shop" });
    const state = inSetup(after(status([worktree, chosen])), SCRIPTS);
    assert.equal(state.setup?.checkout.name, "shop-fix");
    assert.deepEqual(saved(state).extras, []);
    const cwd = worktree.checkout.dir;
    const guess = (from: "main" | "package") => {
      const start = { command: ["make"], cwd, guessed: true, from };
      const never = project("shop-new", { of: "shop", state: "stopped", start });
      return inSetup(after(status([never, chosen])), SCRIPTS);
    };
    assert.equal(names(guess("main"))?.[0], "as in shop");
    assert.equal(names(guess("package"))?.[0], "dev", "a script that has gone since");
    assert.equal(guess("package").setup?.choice?.main, null);
  });

  it("does nothing until the scripts are read, and says when there are none", () => {
    const loading = press(plain, key("e")).state;
    for (const name of ["enter", "m", " ", "down"]) {
      assert.deepEqual(press(loading, key(name)), { state: loading, action: null }, name);
    }
    const without = withSetup(loading, []);
    assert.equal(without.setup, null);
    assert.match(without.message?.text ?? "", /no package\.json with scripts/);
  });

  it("closes when what it showed changed, and saves nothing", () => {
    const state = inSetup(after(bothChosen), SCRIPTS, "j", " ");
    const changes: ProjectStatus[] = [
      { ...chosen, checkout: { ...chosen.checkout, setup: { extras: [] } } },
      ranBefore("shop", { setup: { extras: [CONVEX] }, lastRun: { command: ["make"] } }),
      { ...chosen, gone: true },
      { ...chosen, checkout: { ...chosen.checkout, dir: "/elsewhere" } },
      ranBefore("other"),
    ];
    for (const changed of changes) {
      const next = withStatus(state, status([changed]));
      assert.equal(next.setup, null);
      assert.match(next.message?.text ?? "", /shop changed .* nothing was saved/);
    }
    const same = withStatus(state, structuredClone(bothChosen));
    assert.deepEqual(saved(same).extras, [], "what was pressed stays");
    const started = again(chosen, { pid: 1, startedAt: 1 });
    assert.ok(withStatus(state, status([started])).setup, "running changes nothing about it");
  });

  it("w marks one script for the worktrees of a main checkout, or none", () => {
    const chosenFor = (state: State) => {
      const { action } = press(state, key("enter"));
      if (action?.kind !== "saveSetup") throw new Error("Nothing is saved");
      return action.choice.worktrees;
    };
    const open = (script?: string, ...keys: string[]) =>
      inSetup(after(forWorktrees(script)), LOCAL_SCRIPTS, ...keys);
    assert.equal(chosenFor(open()), null);
    assert.equal(chosenFor(open(undefined, "w")), null, "the main one needs no mark");
    assert.equal(chosenFor(open(undefined, "j", "j", "w")), "dev:local");
    assert.equal(chosenFor(open(undefined, "j", "j", "w", "w")), null);
    assert.equal(chosenFor(open(undefined, "j", "j", "w", "j", "w")), "build", "only one");
    assert.equal(chosenFor(open("dev:local")), "dev:local", "it stays");
    assert.equal(chosenFor(open("dev:local", "j", " ", "j", "m")), "dev:local");
    assert.equal(chosenFor(open("dev", "w")), null);
    assert.equal(chosenFor(open("gone")), "gone", "also when it isn't there now");
    assert.equal(chosenFor(open("gone", "k", "m", " ")), "gone", "which is no main one");
    assert.equal(chosenFor(open("gone", "k", "w")), null);
    assert.deepEqual(saved(open("gone")), { start: "dev", extras: ["dev:convex"] });

    // Outside git, and in a worktree, there is nothing to choose for others.
    const outsideGit = inSetup(after(bothChosen), SCRIPTS, "j", "w");
    assert.equal(chosenFor(outsideGit), undefined);
    const tree = inSetup(after(forWorktrees("dev:local"), "right", "j"), LOCAL_SCRIPTS, "k", "w");
    assert.equal(chosenFor(tree), undefined);
  });

  it("a worktree's own setup begins with what was chosen for all of them", () => {
    const read = forWorktrees("dev:local");
    assert.equal(saved(inSetup(after(read, "right", "j"), LOCAL_SCRIPTS)).start, "dev:local");
    const running = project("shop-fix", {
      of: "shop",
      worktreeChoice: { script: "dev:local", main: "shop" },
    });
    const state = inSetup(after(status([running])), LOCAL_SCRIPTS);
    assert.equal(saved(state).start, "dev:local", "not what it happens to run");
    const missing = inSetup(after(read, "right", "j", "j"), SCRIPTS);
    assert.equal(missing.setup?.choice?.main, null);
    assert.deepEqual(names(missing), names(inSetup(plain, SCRIPTS)));
    assert.equal(saved(press(missing, key("m")).state).start, "dev");
  });

  it("says that the choice for worktrees was saved, and closes when that changed", () => {
    const state = inSetup(after(forWorktrees()), LOCAL_SCRIPTS, "j", "j", "w");
    const said = (from: State) => {
      const { state: next, action } = press(from, key("enter"));
      return withResult(next, action ?? assert.fail(), null).message?.text;
    };
    assert.equal(said(state), "Saved what starts with shop, and in its worktrees.");
    const same = inSetup(after(forWorktrees("dev:local")), LOCAL_SCRIPTS);
    assert.equal(said(same), "Saved what starts with shop.");
    assert.equal(withStatus(state, forWorktrees("dev:local")).setup, null);
    assert.ok(withStatus(state, forWorktrees()).setup);
  });

  it("nothing starts where the script chosen for worktrees is missing", () => {
    const state = after(forWorktrees("dev:local"), "right", "j", "j");
    const { state: next, action } = press(state, key("enter"));
    assert.deepEqual([action, next.question], [null, null]);
    const there = press(after(forWorktrees("dev:local"), "right", "j"), key("enter"));
    assert.equal(there.action?.kind, "start", "without a question, since somebody chose it");
  });

  it("pasted text changes and saves nothing", () => {
    const state = inSetup(plain, SCRIPTS, "j");
    assert.deepEqual(press(state, { kind: "paste", text: " m\r" }), { state, action: null });
    const joined = pressAll(state, [" ", "m", "enter"].map(key));
    assert.deepEqual(joined, { state, actions: [] });
  });
});

describe("messages that are over", () => {
  /** What is said after these reads, all begun after the message. */
  const said = (state: State, ...reads: Status[]): string | null =>
    reads.reduce((now, read) => withStatus(withReadBegun(now), read), state).message?.text ?? null;
  const result = (read: Status, action: Action, error: string | null = null, ...keys: string[]) =>
    withResult(after(read, ...keys), action, error);

  const stopped = {
    ...shop,
    checkout: { ...shop.checkout, run: null },
    state: "stopped",
  } as const;
  const restartedOne = again(shop, { pid: 9, startedAt: 9 });
  const STARTED = "Started shop in the background. It keeps running when you quit.";
  const start: Action = {
    kind: "start",
    checkout: shopFailed.checkout,
    start: shopFailed.start ?? assert.fail(),
  };
  const both = status([accounting, shopFailed]);
  const runs = status([accounting, shop]);

  it("a start that failed since says so, and what to press for the reason", () => {
    const FAILED = "shop ended with an error.";
    const here = result(both, start, null, "down");
    assert.equal(said(here, runs), STARTED);
    assert.equal(said(here, runs, both), `${FAILED} Press o to see why.`);
    assert.equal(said(here, both), `${FAILED} Press o to see why.`, "it never was seen running");
    assert.equal(withStatus(withReadBegun(here), both).message?.error, true);

    const elsewhere = result(both, start);
    assert.equal(said(elsewhere, runs, both), `${FAILED} Select it and press o to see why.`);
    const searching = result(both, start, null, "/", "o");
    assert.equal(said(searching, both), `${FAILED} Its output says why.`, "o is a letter");
    const other = status([{ ...accounting, hasOutput: true }, shopFailed]);
    assert.equal(said(result(other, start, null, "o"), other), `${FAILED} Its output says why.`);
    assert.equal(said(result(both, start, null, "down", "o"), both), FAILED, "it is on the screen");
    const silent = status([{ ...shopFailed, hasOutput: false }]);
    assert.equal(said(result(silent, start), silent), FAILED);
  });

  it("follows the selection, and goes when the project runs again", () => {
    const failed = withStatus(withReadBegun(result(both, start)), both);
    const alone = status([shopFailed]);
    assert.match(said(failed, alone) ?? "", /error\. Press o/, "the other one is gone");
    assert.equal(said(failed, both, runs), null);
    assert.equal(press(failed, key("z")).state.message, null);
    assert.equal(said(press(failed, key("z")).state, both), null, "it doesn't come back");
  });

  it("a read that began before the start doesn't count", () => {
    const started = result(both, start);
    assert.equal(withStatus(started, both).message?.text, STARTED);
    assert.equal(withStatus(withReadBegun(after(both)), both).message, null);
  });

  it("each message goes when it no longer holds, and not before", () => {
    const { checkout } = shop;
    const stop: Action = { kind: "stopProject", checkout };
    const forget: Action = { kind: "forget", checkout };
    const row = selectedRow(after(held, "down", "down"));
    const stopProgram: Action = {
      kind: "stopProgram",
      row: row?.kind === "program" ? row : assert.fail(),
    };
    const freed = status(held.projects);
    const heldAgain = status(held.projects, heldBy("travel", program({ pid: 5 })));
    const heldByOther = status(held.projects, heldBy("node", program({ pid: 5 })));
    const goes = (name: string | null, ...projects: ProjectStatus[]) =>
      status(projects, { kind: "proxy" }, name);
    const none = status([accounting]);
    const gone = status([accounting, stopped]);
    const other = status([accounting, restartedOne]);
    const kill = "It hasn't ended. Run: kill -9 4102";

    const cases: [what: string, Action, error: string | null, holds: Status[], over: Status][] = [
      ["started, then stopped", start, null, [runs, runs], gone],
      ["started, then forgotten", start, null, [runs], none],
      ["started, then another run", start, null, [runs], other],
      ["started without the proxy", start, "Only its window works.", [runs], gone],
      ["stopped, then started again", stop, null, [gone, none], other],
      ["didn't stop, then did", stop, kill, [runs, runs], gone],
      ["didn't stop, then another run", stop, kill, [runs], other],
      ["program stopped, then back", stopProgram, null, [freed, heldByOther], heldAgain],
      ["program didn't stop, then did", stopProgram, kill, [held, held], freed],
      ["program didn't stop, then another", stopProgram, kill, [held], heldAgain],
      ["forgotten, then back", forget, null, [none], runs],
      ["not forgotten because it runs", forget, "It runs.", [runs], gone],
      [
        "localhost, then elsewhere",
        { kind: "setDefault", name: "shop", ports: [3000] },
        null,
        [goes("shop", shop)],
        goes(null, shop),
      ],
      [
        "localhost, then that ended",
        { kind: "setDefault", name: "shop", ports: [3000] },
        null,
        [goes("shop", shop)],
        goes("shop", stopped),
      ],
      [
        "the list, then a project",
        { kind: "setDefault", name: null, ports: [3000] },
        null,
        [goes(null, shop)],
        goes("shop", shop),
      ],
    ];
    for (const [what, action, error, holds, over] of cases) {
      const state = result(runs, action, error);
      const text = state.message?.text;
      for (let i = 1; i <= holds.length; i += 1) {
        assert.equal(said(state, ...holds.slice(0, i)), text, `${what}: still true`);
      }
      assert.equal(said(state, ...holds, over), null, `${what}: over`);
    }
  });

  it("one about several projects goes when it no longer holds of them all", () => {
    const { projects } = evening;
    const checkouts = projects.slice(0, 3).map(({ checkout }) => checkout);
    const resume: Action = { kind: "resume", checkouts };
    const stopAll: Action = { kind: "stopAll", checkouts };
    const clear: Action = { kind: "clear", checkouts, finished: [] };
    const ended = (state: "stopped" | "failed", ...which: number[]) => ({
      ...evening,
      projects: projects.map((one, i) =>
        which.includes(i) ? { ...one, checkout: { ...one.checkout, run: null }, state } : one,
      ),
    });
    const stopped = ended("stopped", 0, 1, 2);
    const kill = "2 of 3 projects were stopped.\nHasn't ended. Run: kill -9 4101";
    const cases: [what: string, Action, error: string | null, holds: Status, over: Status][] = [
      ["resumed, then one stopped", resume, null, evening, ended("stopped", 1)],
      ["resumed in part, then changed", resume, "No.", ended("stopped", 1), evening],
      ["all stopped, then one runs", stopAll, null, stopped, ended("stopped", 0, 1)],
      ["one didn't stop, then did", stopAll, kill, ended("stopped", 1, 2), stopped],
      ["forgotten, then back", clear, null, status([bakery]), stopped],
      ["one wasn't forgotten, then was", clear, "Open.", stopped, status([bakery])],
    ];
    for (const [what, action, error, holds, over] of cases) {
      const state = result(evening, action, error);
      assert.equal(said(state, holds, holds), state.message?.text, `${what}: still true`);
      assert.equal(said(state, holds, over), null, `${what}: over`);
    }

    const resumed = result(evening, resume);
    assert.match(resumed.message?.text ?? "", /^Started 3 projects in the background\. They keep/);
    assert.equal(
      said(resumed, evening, ended("failed", 0, 2)),
      "accounting and gallery ended with an error. Their output says why.",
    );
    assert.equal(said(resumed, evening, ended("failed", 2)), "gallery ended with an error.");
  });

  it("saving says when it applies, until the project is started again", () => {
    const save = (read: Status) => {
      const step = press(inSetup(after(read), SCRIPTS), key("enter"));
      return withResult(step.state, step.action ?? assert.fail(), null);
    };
    const runs = status([shop]);
    const state = save(runs);
    const text = "Saved what starts with shop.";
    assert.equal(
      state.message?.text,
      `${text} It is running, so this applies when it starts next.`,
    );
    assert.equal(said(state, runs), state.message?.text);
    assert.equal(said(state, runs, status([restartedOne])), null);
    assert.equal(save(bothChosen).message?.text, text);
  });

  it("a reason that doesn't depend on a run stays", () => {
    const { checkout } = shop;
    const cases: [Action, string, Status][] = [
      [start, "shop didn't start.", both],
      [
        { kind: "stopProject", checkout },
        "shop has ended, but its port is in use.",
        status([stopped]),
      ],
      [{ kind: "open", checkout }, "Chrome was not found.", status([stopped])],
      [{ kind: "setDefault", name: "shop", ports: [3000] }, "No permission.", runs],
    ];
    for (const [action, error, read] of cases) {
      assert.equal(said(result(runs, action, error), read, read), error);
    }
    const opened = result(runs, { kind: "open", checkout });
    assert.equal(said(opened, status([stopped])), "Opened shop.");
  });
});

describe("moving a program to Portmates", () => {
  const asked = () => after(outside, "down", "down", "m");
  const stray = (more: Parameters<typeof program>[0] = {}) =>
    program({ pid: 82_999, startedAt: outsideStart, ...more });
  const [port] = outside.ports;
  const outsideStart = port?.holder.kind === "program" ? port.holder.program.startedAt : 0;
  const now = (project: ProjectStatus, holder = heldBy("travel", stray(), "travel")) =>
    status([accounting, shop, project], holder);

  it("asks first, and only y does it, once", () => {
    assert.equal(asked().question?.kind, "move");
    for (const other of ["m", "x", "enter", "Y"]) {
      assert.equal(press(asked(), key(other)).action, null, other);
    }
    for (const no of ["esc", "n"]) {
      const { state, action } = press(asked(), key(no));
      assert.deepEqual([state.question, action], [null, null]);
    }
    const { state, action } = press(asked(), key("y"));
    assert.ok(action?.kind === "move");
    assert.deepEqual(
      [action.row.program.pid, action.row.ports, action.checkout.name, action.start.command],
      [82_999, [3000], "travel", ["bun", "run", "dev"]],
    );
    assert.deepEqual(state.busy, actionIds(action));
    for (const again of ["m", "x"]) assert.equal(press(state, key(again)).state.question, null);
  });

  it("is only there for a project that can be started and doesn't run", () => {
    const offered = (read: Status) => {
      const { question } = after(read, ...Array(9).fill("up"), "down", "down", "m");
      return question?.kind === "move";
    };
    const stopped = ranBefore("travel");
    assert.equal(offered(now(stopped)), true);
    assert.equal(offered(now(stopped, heldBy("travel", stray()))), false, "no known project");
    assert.equal(offered(now(stopped, heldBy("x", stray(), "x"))), false, "not registered");
    assert.equal(offered(now(ranBefore("travel", { gone: true }))), false, "its folder is gone");
    assert.equal(offered(now(project("travel", { state: "stopped" }))), false, "no command");
    const runs = status([accounting, travel], heldBy("travel", stray(), "travel"));
    assert.equal(offered(runs), false, "it runs through Portmates too");
  });

  it("the question goes away when what it named is no longer so", () => {
    const stays = (read: Status) => withStatus(asked(), read).question !== null;
    const stopped = ranBefore("travel");
    assert.equal(stays(now(stopped)), true);
    const same = (more: Parameters<typeof program>[0]) => heldBy("travel", stray(more), "travel");
    assert.equal(stays(now(stopped, same({ pid: 5 }))), false, "another process");
    assert.equal(stays(now(stopped, same({ startedAt: 7 }))), false, "the same pid, later");
    assert.equal(stays(now(stopped, { kind: "proxy" } as never)), false, "it ended");
    const other = { command: ["vite"], cwd: `${HOME}/Projects/travel` };
    assert.equal(
      stays(now(ranBefore("travel", { start: { ...other, guessed: false, from: "setup" } }))),
      false,
    );
    assert.equal(stays(now(travel)), false, "it runs");
  });

  it("then its project is selected, and the message says where it runs", () => {
    const { state, action } = press(asked(), key("y"));
    assert.ok(action);
    const ready = project("travel", { background: true });
    const read = status([accounting, shop, ready]);
    const result = withReadBegun(withResult(state, action, null));
    const done = withStatus(result, read, actionIds(action));
    assert.equal(selected(done), "travel");

    // The usual order: a read finds that the program ended while its project still starts.
    const other = { port: 3005, holder: heldBy("gallery", program({ pid: 9 })) };
    const stopped = status([accounting, shop, ranBefore("travel")]);
    const between = withStatus(state, { ...stopped, ports: [...stopped.ports, other] });
    assert.equal(selected(between), "travel");
    assert.match(done.message?.text ?? "", /^Moved travel to Portmates\./);
  });

  it("a failure stays with the program while that runs, and else with the project", () => {
    const { state, action } = press(asked(), key("y"));
    assert.ok(action);
    const failed = withReadBegun(withResult(state, action, "It hasn't ended."));
    assert.deepEqual(failed.busy, actionIds(action), "what became of it isn't read yet");
    const still = withStatus(failed, outside, actionIds(action));
    assert.deepEqual(still.busy, []);
    assert.deepEqual([selected(still), still.message?.text], ["program 82999", "It hasn't ended."]);

    const back = withStatus(withReadBegun(still), status([accounting, shop, travel]));
    assert.equal(back.message, null, "it ended after all");

    const reason = "It was stopped, but not started.";
    const stopped = withReadBegun(withResult(state, action, reason));
    const gone = withStatus(stopped, status([accounting, shop, ranBefore("travel")]));
    assert.deepEqual([selected(gone), gone.message?.text], ["travel", reason]);
    const runs = withStatus(gone, status([accounting, shop, travel]));
    assert.equal(withStatus(runs, status([accounting, ranBefore("travel")])).message, null);
  });

  it("a project that ends right after it was moved says that, and what to press", () => {
    const { state, action } = press(asked(), key("y"));
    assert.ok(action);
    const failed = { ...ranBefore("travel", { hasOutput: true }), state: "failed" as const };
    const result = withReadBegun(withResult(state, action, null));
    const { message } = withStatus(result, status([accounting, shop, failed]), actionIds(action));
    assert.equal(
      message?.text,
      "travel was stopped and started through Portmates, but then ended with an error. " +
        "Press o to see why.",
    );
  });

  it("pasted text neither asks nor moves", () => {
    const state = after(outside, "down", "down");
    const pasted = pressAll(state, [key("m"), key("y")]);
    assert.deepEqual([pasted.state.question, pasted.actions], [null, []]);
  });
});

describe("keeping a project on", () => {
  const kept = (state: State) => {
    const { action } = press(state, key("i"));
    return action?.kind === "setKeepOn" ? [action.checkout.name, action.keepOn] : null;
  };

  it("i is there where the details say something about it", () => {
    assert.deepEqual(kept(after(unused, "down")), ["gallery", true]);
    assert.deepEqual(kept(after(keptOn, "down")), ["gallery", false]);
    assert.deepEqual(kept(after(idleStopped, "down", "down")), ["gallery", true]);
    assert.equal(kept(after(unused)), null, "used");
    assert.equal(kept(after(unused, "down", "down", "down")), null, "stopped by hand");
    for (const read of [unused, keptOn, idleStopped]) {
      const off = { ...read, idleHours: 0 };
      assert.equal(kept(after(off, "down", ...(read === idleStopped ? ["down"] : []))), null);
    }
  });

  it("does it once, and the message goes when it no longer holds", () => {
    const { state, action } = press(after(unused, "down"), key("i"));
    assert.ok(action);
    assert.equal(kept(state), null);
    const done = withStatus(withResult(state, action, null), keptOn, actionIds(action));
    assert.equal(done.message?.text, "gallery stays on until you stop it.");
    assert.deepEqual(kept(done), ["gallery", false]);
    assert.equal(withStatus(withReadBegun(done), keptOn).message?.text, done.message?.text);
    assert.equal(withStatus(withReadBegun(done), unused).message, null);
  });

  it("isn't among pasted text", () => {
    assert.deepEqual(pressAll(after(unused, "down"), [key("i"), key("i")]).actions, []);
  });
});

describe("a project on another port", () => {
  it("has no window or address to offer, but can be stopped", () => {
    const state = after(wrongPort, "down");
    for (const name of ["enter", "u", "l"]) assert.equal(press(state, key(name)).action, null);
    assert.equal(press(state, key("x")).state.question?.kind, "stopProject");
  });

  it("the message that it was started makes room for what is wrong", () => {
    const [, recipes] = wrongPort.projects;
    assert.ok(recipes);
    const { wrongPort: _, ...fine } = recipes;
    const start = { command: ["vite"], cwd: "/", guessed: false, from: "last" as const };
    const { state, action } = press(
      after(status([ranBefore("recipe-book", { start })])),
      key("enter"),
    );
    assert.equal(action?.kind, "start");
    const result = withReadBegun(withResult(state, action as Action, null));
    const started = withStatus(result, status([fine]), actionIds(action as Action));
    assert.match(started.message?.text ?? "", /^Started recipe-book/);
    assert.equal(withStatus(started, status([recipes])).message, null);
  });

  it("has them when another of its apps answers", () => {
    // With several ports, which one to set would be a guess.
    const [, recipes] = wrongWith({ choose: null }).projects;
    assert.ok(recipes);
    const ports = [
      { app: "web", publicPort: 3000, privatePort: 42_000 },
      { app: "admin", publicPort: 3001, privatePort: 42_001 },
    ];
    const read = withProject(wrongPort, {
      ...recipes,
      state: "silent",
      checkout: { ...recipes.checkout, ports },
    });
    assert.equal(press(after(read, "down"), key("enter")).action?.kind, "open");
  });
});

describe("setting the port", () => {
  const asked = (read = wrongPort) => after(read, "down", "enter");
  const change = (read = wrongPort) => {
    const { state, action } = press(asked(read), key("y"));
    assert.ok(action?.kind === "setPort");
    return { state, action };
  };
  const fixed = project("recipe-book", {
    ports: [["web", 5100, 42_020]],
    background: true,
    pid: 5000,
  });

  it("asks first, and only y does it, once", () => {
    assert.equal(asked().question?.kind, "setPort");
    for (const other of ["enter", "l", "x"]) {
      assert.equal(press(asked(), key(other)).action, null, other);
    }
    assert.equal(press(asked(), key("esc")).state.question, null);
    const { state, action } = change();
    assert.deepEqual([action.owner, action.port], ["recipe-book", 5100]);
    assert.deepEqual(state.busy, actionIds(action));
    assert.equal(press(state, key("enter")).state.question, null);
    assert.equal(press(state, key("x")).state.question, null, "it is being stopped already");
  });

  it("isn't offered where it would be a guess, or wouldn't count", () => {
    const offered = (read: Status) => asked(read).question !== null;
    assert.equal(offered(wrongWith({ isGuess: true, found: [5100, 5101] })), false);
    assert.equal(offered(wrongWith({ choose: null })), false, "a portmates.json names it");
    assert.equal(offered(wrongWith({ choose: null, isSet: true })), true, "only to start again");
    assert.equal(offered(wrongWith({ choose: null, isSet: true }, false)), false, "in a terminal");
    assert.equal(offered(wrongWith({}, false)), true);
  });

  it("the question goes away when what it named is no longer so", () => {
    assert.ok(withStatus(asked(), structuredClone(wrongPort)).question);
    const other = { name: "recipe-book", port: 5200, isMain: false };
    const changes = [
      wrongWith({ choose: other }),
      wrongWith({ choose: null }),
      wrongWith({ choose: { ...other, port: 5100, name: "main" } }),
      status([accounting, fixed]),
      status([accounting]),
    ];
    for (const read of changes) {
      const state = withStatus(asked(), read);
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /recipe-book .* so nothing was changed/);
    }
  });

  it("the message says what is done, and stays until that is over", () => {
    const { state, action } = change();
    const done = withReadBegun(withResult(state, action, null));
    assert.equal(done.message?.text, "recipe-book is set to port 5100, and was started again.");
    const read = withStatus(done, status([accounting, fixed]), actionIds(action));
    assert.deepEqual([read.busy, read.message?.text], [[], done.message?.text]);
    assert.equal(selected(read), "recipe-book");
    const stopped = status([accounting, ranBefore("recipe-book")]);
    assert.equal(withStatus(read, stopped).message, null);
    const failed = withStatus(read, status([ranBefore("recipe-book", { state: "failed" })]));
    assert.equal(failed.message?.text, "recipe-book ended with an error.");
  });

  it("in a terminal, the message says when it counts until that was done", () => {
    const read = wrongWith({}, false);
    const { state, action } = change(read);
    const done = withReadBegun(withResult(state, action, null));
    assert.equal(
      done.message?.text,
      "recipe-book is set to port 5100, which counts from its next start.",
    );
    const set = wrongWith({ choose: null, isSet: true }, false);
    const still = withStatus(done, set, actionIds(action));
    assert.equal(still.message?.text, done.message?.text);
    assert.equal(withStatus(still, status([accounting, fixed])).message, null);
  });

  it("a failure stays until something about the project is different", () => {
    const { state, action } = change();
    const failed = withReadBegun(withResult(state, action, "It is set, but it isn't running."));
    assert.deepEqual(failed.busy, actionIds(action), "what became of it isn't read yet");
    const stopped = status([accounting, ranBefore("recipe-book")]);
    const read = withStatus(failed, stopped, actionIds(action));
    assert.deepEqual([read.busy, read.message?.error], [[], true]);
    assert.equal(withStatus(read, stopped).message?.text, "It is set, but it isn't running.");
    assert.equal(withStatus(read, status([accounting, fixed])).message, null);
  });

  it("shows Stopping while it is stopped, and Starting after that", () => {
    const { state } = change();
    const word = (now: State) => {
      const row = selectedRow(now);
      return row?.kind === "project" && [isStopping(now, row), isBeingStarted(now, row.project)];
    };
    assert.deepEqual(word(state), [true, true]);
    const between = withStatus(state, status([accounting, ranBefore("recipe-book")]));
    assert.deepEqual(word(between), [false, true]);
    assert.equal(press(between, key("enter")).action, null, "not started twice");
  });

  it("pasted text neither asks nor sets", () => {
    const pasted = pressAll(after(wrongPort, "down"), ["a", "enter", "y"].map(key));
    assert.deepEqual([pasted.state.question, pasted.actions], [null, []]);
  });
});

describe("starting at login", () => {
  const pressed = (state: State) => {
    const { state: next, action } = press(state, key("l"));
    if (next.question) return "asks";
    return action?.kind === "setAutostart" ? [action.checkout.name, action.autostart] : null;
  };

  it("only the first one asks", () => {
    assert.equal(pressed(after(everyday, "down")), "asks");
    assert.deepEqual(pressed(after(atLogin, "down")), ["shop", true]);
    assert.deepEqual(pressed(after(atLogin)), ["accounting", false]);
    const { action } = press(after(everyday, "down", "l"), key("y"));
    assert.deepEqual(action, {
      kind: "setAutostart",
      checkout: shop.checkout,
      autostart: true,
      isOnly: true,
    });
  });

  it("is there only when it is known for sure how it starts", () => {
    assert.equal(pressed(after(status([bakery]))), null, "a guess");
    assert.equal(pressed(after(status([gallery]))), "asks");
    const { lastRun: _, ...unknown } = shop.checkout;
    assert.equal(pressed(after(status([{ ...shop, checkout: unknown }]))), null);
    const lost = { ...gallery, gone: true };
    assert.equal(pressed(after(status([lost]), "s")), null);
    const lostLogin = { ...lost, checkout: { ...gallery.checkout, autostart: true as const } };
    assert.equal(pressed(after(status([lostLogin]), "s")), null, "f does it");
  });

  it("the question goes away when that is no longer so", () => {
    const asked = after(everyday, "down", "l");
    assert.ok(withStatus(asked, structuredClone(everyday)).question);
    const chosen = {
      ...accounting,
      checkout: { ...accounting.checkout, autostart: true as const },
    };
    for (const read of [status([accounting]), withProject(everyday, chosen)]) {
      const state = withStatus(asked, read);
      assert.equal(state.question, null);
      assert.match(state.message?.text ?? "", /shop .* so nothing was changed/);
    }
  });

  it("says that it is looking, then what is so, and anything that may keep it from that", () => {
    const { state, action } = press(after(atLogin, "down"), key("l"));
    assert.ok(action);
    assert.equal(state.message?.text, "Checking whether shop can start when you log in…");
    assert.equal(pressed({ ...state, message: null }), null, "not twice");
    const done = withResult(state, action, null, undefined, ["It is turned off."]);
    const text = "shop starts when you log in from now on, and then stays on.";
    assert.equal(done.message?.text, `${text}\nIt is turned off.`);
    const chosen = { ...shop, checkout: { ...shop.checkout, autostart: true as const } };
    const now = withStatus(withReadBegun(done), withProject(atLogin, chosen), actionIds(action));
    assert.equal(now.message?.text, done.message?.text);
    assert.equal(withStatus(now, atLogin).message, null, "somebody undid it");
  });

  it("says when the last one was taken off", () => {
    const off = (read: Status) => {
      const { state, action } = press(after(read), key("l"));
      assert.ok(action);
      return withResult(state, action, null).message?.text;
    };
    assert.equal(off(atLogin), "accounting no longer starts when you log in.");
    assert.equal(
      off(backAtLogin),
      "accounting no longer starts when you log in. No project does now, so the login item is gone.",
    );
  });

  it("those are always listed, and stay on without i", () => {
    const late = ranBefore("late", { autostart: true });
    const read = status([...idle.projects, late]);
    const names = groups(after(read)).flatMap(({ rows }) => rows.map(({ id }) => id));
    assert.deepEqual([names.length, names.at(-1)], [9, "project late"]);
    const unusedToo = project("shop", { background: true, unused: 9_000_000, autostart: true });
    assert.equal(press(after(status([unusedToo])), key("i")).action, null);
  });

  it("r stays while nothing else runs", () => {
    const { action } = press(after(backAtLogin), key("r"));
    assert.ok(action?.kind === "resume");
    assert.deepEqual(
      action.checkouts.map(({ name }) => name),
      ["shop", "bakery"],
    );
    const more = { ...backAtLogin, projects: [travel, ...backAtLogin.projects] };
    assert.equal(press(after(more), key("r")).action, null);
  });

  it("isn't among pasted text", () => {
    assert.deepEqual(pressAll(after(atLogin), ["l", "l"].map(key)).actions, []);
  });
});

describe("plain localhost", () => {
  const both = { kind: "setDefault" as const, ports: [3000, 3001] };
  const said = (action: Action) => withResult(after(everyday), action, null).message?.text;

  it("the message names the ports, and who lost them", () => {
    const { action } = press(after(everyday, "down"), key("u"));
    assert.ok(action);
    assert.equal(
      said(action),
      "Plain localhost:3000 now goes to shop, and no longer to accounting.",
    );
    assert.equal(
      said({ ...both, name: "shop", from: ["a", "b"] }),
      "Plain localhost:3000 and localhost:3001 now go to shop, and no longer to a and b.",
    );
    assert.equal(
      said({ ...both, name: null }),
      "Plain localhost:3000 and localhost:3001 now show the project list.",
    );
    assert.equal(
      said({ ...both, name: null, ports: [3000] }),
      "Plain localhost:3000 now shows the project list.",
    );
  });
});

describe("one folder that is gone", () => {
  it("c asks what f asks, from any other row", () => {
    const lost = project("lost", { state: "stopped", gone: true });
    const read = status([shop, lost]);
    const question = { kind: "forget", checkout: lost.checkout, gone: true };
    assert.deepEqual(after(read, "c").question, question);
    assert.equal(after(read, "s", "down", "c").question, null, "f does it there");
    assert.deepEqual(after(read, "s", "down", "f").question, question);
    assert.deepEqual(after(status([lost]), "c").question, question, "with nothing to select");
  });
});
