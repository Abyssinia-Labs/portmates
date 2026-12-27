import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { initialState, type State, withResult, withStatus } from "../../src/dashboard/state.ts";
import { ago, duration, shellPath, typed, width } from "../../src/dashboard/text.ts";
import { draw, paint, showsArt, tintCode } from "../../src/dashboard/view.ts";
import type { Status, WrongPort } from "../../src/types.ts";
import {
  after,
  atLogin,
  backAtLogin,
  bakery,
  bakeryWorktrees,
  beside,
  besideConvex,
  bothChosen,
  CONVEX,
  evening,
  everyday,
  example,
  families,
  finishedIn,
  forWorktrees,
  gallery,
  HOME,
  held,
  heldBy,
  idle,
  idleStopped,
  inFile,
  inSetup,
  keptOn,
  key,
  LOCAL_SCRIPTS,
  lines,
  manyPorts,
  manyStopped,
  manyWorktrees,
  NOW,
  opened,
  outside,
  press,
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
  unseen,
  unused,
  uses,
  withBare,
  withGone,
  withProject,
  worktrees,
  wrongPort,
  wrongWith,
} from "./helpers.ts";

const SIZES = [40, 41, 47, 59, 60, 79, 80, 81, 100, 133, 200].flatMap((columns) =>
  [10, 11, 13, 16, 20, 24, 50].map((rows) => [columns, rows] as const),
);

describe("the opening art", () => {
  const boats = (state: State, columns: number) =>
    lines(state, columns, 26).join("\n").split("\\____/").length - 1;

  it("has a boat for each running project, as many as fit", () => {
    assert.equal(boats(opened(everyday), 100), 3);
    assert.equal(boats(opened(everyday), 61), 2);
    assert.equal(boats(opened(everyday), 60), 0);
    assert.equal(boats(opened(status([], { kind: "nobody" })), 100), 0);
  });

  it("doesn't go when what the projects use is measured", () => {
    const projects = everyday.projects.map(({ usage: _, ...project }) => project);
    const [before, after] = [{ ...everyday, projects }, everyday].map((read) =>
      lines(opened(read), 80),
    );
    assert.match(after?.join("\n") ?? "", /\\____\//);
    assert.deepEqual(after?.slice(0, 6), before?.slice(0, 6));
    assert.doesNotMatch(after?.join("\n") ?? "", /Uses/);
    assert.match(lines(opened(everyday), 80, 25).join("\n"), /\\____\/[\s\S]*Uses/);
  });

  it("is only there when everything else fits as well", () => {
    for (const read of [everyday, held, manyStopped, manyWorktrees, evening, wrongPort, unused]) {
      for (const [columns, rows] of SIZES) {
        const screen = { columns, rows, homeDir: HOME, now: NOW };
        const [title, ...plain] = lines(after(read), columns, rows);
        const shown = lines(opened(read), columns, rows);
        if (!showsArt(opened(read), screen)) {
          assert.deepEqual(shown, [title, ...plain]);
          continue;
        }
        const filled = (all: string[]) => all.filter((line) => !/^$|^ {2}Uses /.test(line));
        assert.deepEqual(filled(shown.slice(4)), filled(plain), `${columns} × ${rows}`);
      }
    }
  });
});

function assertFits(state: State, what: string) {
  for (const [columns, rows] of SIZES) {
    const drawn = draw(state, { columns, rows, homeDir: HOME, now: NOW });
    assert.equal(drawn.length, rows, what);
    for (const line of drawn) {
      const text = line.spans.map((span) => span.text).join("");
      assert.ok(width(text) <= columns, `${what}, ${columns} × ${rows}: ${text}`);
      assert.doesNotMatch(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, what);
    }
  }
}

describe("the screens in docs/dashboard.md", () => {
  it("everyday, and in a light terminal", () => {
    assert.deepEqual(lines(after(everyday, "down")), example(0));
    // Only the tint is the dashboard's own colour, and it follows the terminal's.
    const state = after(everyday, "down");
    const drawn = draw(state, { columns: 100, rows: 24, homeDir: HOME, now: NOW });
    const [dark, light] = (
      [
        [
          [227, 236, 240],
          [16, 32, 43],
        ],
        [
          [16, 32, 43],
          [255, 255, 255],
        ],
      ] as const
    ).map(([text, background]) => tintCode([...text], [...background], true));
    const painted = (tint = "") => drawn.map((line) => paint(line, 100, true, tint)).join("\n");
    assert.notEqual(painted(light), painted(dark));
    assert.equal(painted(light).replaceAll(light ?? "", dark ?? ""), painted(dark));
  });

  it("60 columns", () => {
    assert.deepEqual(lines(after(everyday, "down"), 60), example(1));
  });

  it("another program holds a port", () => {
    assert.deepEqual(lines(after(held, "down", "down")), example(2));
  });

  it("the question about that program", () => {
    const shown = lines(after(held, "down", "down", "x"));
    assert.deepEqual(shown.slice(-8), example(3));
    assert.deepEqual(shown.slice(0, 16), example(2).slice(0, 16), "the rest stays");
  });

  it("the question about a project", () => {
    const shown = lines(after(everyday, "down", "x"));
    assert.deepEqual(shown.slice(-1), example(4));
    // The keys took two lines, so there is a blank one more above the details.
    const rest = (all: string[]) => all.filter((line) => line !== "");
    assert.deepEqual(rest(shown).slice(0, -1), rest(example(0)).slice(0, -2), "the rest stays");
  });

  it("search", () => {
    assert.deepEqual(lines(after(manyWorktrees, "/", ..."par")), example(5));
  });

  it("more than eight stopped", () => {
    assert.deepEqual(lines(after(manyStopped, ..."jjj"), 100, 30), example(6));
    const all = lines(after(manyStopped, ..."jjj", "s"), 100, 40).join("\n");
    assert.doesNotMatch(all, /more stopped/);
    assert.match(all, /s show fewer\s+X stop all {3}q quit$/);
  });

  it("nothing registered yet", () => {
    assert.deepEqual(lines(after(status([], { kind: "nobody" }))), example(7));
  });

  it("starting a stopped project", () => {
    assert.deepEqual(lines(after(beside(shopStopped), "down", "down")), example(8));
  });

  it("the first start asks", () => {
    const state = after(beside(shopStopped), ..."jjjj", "enter");
    assert.deepEqual(lines(state), example(9));
    const drawn = draw(state, { columns: 100, rows: 24, homeDir: HOME, now: NOW });
    const question = drawn.at(-1)?.spans.find(({ text }) => text.startsWith("Start bakery"));
    assert.deepEqual(question, { text: "Start bakery with bun run dev?", bold: true });
  });

  it("a start that failed", () => {
    assert.deepEqual(lines(after(beside(shopFailed), "down", "down")), example(10));
  });

  it("the output of one that failed", () => {
    const printed = example(11).slice(2, 7).join("\n");
    const state = after(beside(shopFailed), "down", "down", "o");
    assert.deepEqual(lines(showing(state, `${printed}\n`)), example(11));
    const running = lines(after(everyday, "down", "o"))[0];
    assert.match(running ?? "", /^shop output +Ready, 38m$/);
  });

  it("nothing runs", () => {
    assert.deepEqual(lines(after(idle)), example(12));
  });

  it("worktrees below their project", () => {
    assert.deepEqual(lines(after(worktrees, "down")), example(13));
  });

  it("projects whose folder is gone, and forgetting all of those", () => {
    assert.deepEqual(lines(after(withGone)), example(14));
    assert.deepEqual(lines(after(withGone, "c")), example(15));
    assert.deepEqual(lines(after(withGone, "s", "down", "down")), example(30));
  });

  it("stopped worktrees: folded, open, forgetting the finished ones, and 80 columns", () => {
    const main = after(families, ...TO_BAKERY);
    assert.deepEqual(lines(main, 100, 34), example(43));
    const open = after(families, ...TO_BAKERY, "right", ..."jjjjjj");
    assert.deepEqual(lines(open, 100, 36), example(44));
    assert.deepEqual(lines(press(main, key("c")).state, 100, 34).slice(-10), example(45));
    assert.deepEqual(lines(main, 80), example(46));
  });

  it("choosing what starts, also in a worktree", () => {
    assert.deepEqual(lines(inSetup(after(bothChosen), SCRIPTS, "down")), example(16));
    assert.deepEqual(
      lines(inSetup(after(bothChosen, "right", "down"), SCRIPTS, "down")),
      example(17),
    );
  });

  it("something alongside failed, and the output of both", () => {
    const state = after(besideConvex("failed"), "down");
    assert.deepEqual(lines(state), example(18));
    const printed = example(19).slice(2, 10).join("\n");
    const open = showing(press(state, key("o")).state, `${printed}\n`);
    assert.deepEqual(lines(open), example(19));
    const drawn = draw(open, { columns: 100, rows: 24, homeDir: HOME, now: NOW });
    const cyan = drawn.flatMap(({ spans }) => spans).filter(({ color }) => color === "cyan");
    assert.deepEqual(
      cyan.map(({ text }) => text),
      Array(4).fill("dev:convex │"),
    );
  });

  it("after a restart, and stopping everything", () => {
    assert.deepEqual(lines(after(restarted)), example(20));
    assert.deepEqual(lines(after(evening, "X")), example(21));
  });

  it("another port than expected", () => {
    assert.deepEqual(lines(after(wrongPort, "down")), example(22));
  });

  it("a program that can be moved, and the question", () => {
    assert.deepEqual(lines(after(outside, "down", "down")), example(23));
    assert.deepEqual(lines(after(outside, "down", "down", "m")), example(24));
  });

  it("a worktree without packages", () => {
    assert.deepEqual(lines(refusedStart()), example(25));
  });

  it("not used for a while, kept on, and stopped for it", () => {
    assert.deepEqual(lines(after(unused, "down")), example(26));
    assert.deepEqual(lines(after(keptOn, "down")), example(27));
    assert.deepEqual(lines(after(idleStopped, "down", "down")), example(28));
  });

  it("80 columns, and more ports than there is room for", () => {
    assert.deepEqual(lines(after(everyday, "down"), 80), example(29));
    assert.deepEqual(lines(after(manyPorts, "down")), example(31));
  });

  it("starting at login: the question, chosen, turned off, and after a restart", () => {
    assert.deepEqual(lines(after(everyday, "down", "l")), example(32));
    assert.deepEqual(lines(after(atLogin, "down", "down")), example(33));
    assert.deepEqual(lines(after({ ...atLogin, loginItemOff: true })), example(34));
    assert.deepEqual(lines(after(backAtLogin)), example(35));
  });

  it("setting the port, and a portmates.json that comes before that", () => {
    assert.deepEqual(lines(after(wrongPort, "down", "enter")), example(36));
    assert.deepEqual(lines(after(inFile, "down")), example(37));
  });

  it("restarting, and in a window without the times", () => {
    assert.deepEqual(lines(after(restarting, "down")), example(47));
    const narrow = lines(after(restarting, "down"), 60).join("\n");
    assert.match(narrow, /› ◌ shop +3000 +Restarting\n/);
  });

  it("the opening, here and in the README", () => {
    assert.deepEqual(lines(opened(everyday)), example(38));
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    assert.ok(readme.includes(`\`\`\`text\n${lines(opened(everyday), 80).join("\n")}\n\`\`\`\n`));
  });
});

/** What enter gives for a worktree without packages. */
const refusedStart = (): State => {
  const { state, action } = press(after(withBare, "down", "right", "down"), key("enter"));
  assert.ok(action);
  const reason =
    "It was not started: it has no node_modules, so it would run with shop’s packages.\n" +
    "Run this in its folder first:";
  return withResult(state, action, reason, "bun install --frozen-lockfile");
};

describe("other sizes", () => {
  it("few rows: the details go before the list does", () => {
    const shown = lines(after(everyday, "down"), 100, 12);
    assert.doesNotMatch(shown.join("\n"), /Address/);
    for (const name of ["accounting", "shop", "travel"]) {
      assert.ok(shown.some((line) => line.includes(`● ${name}`) || line.includes(`◌ ${name}`)));
    }
    assert.match(shown.at(-2) ?? "", /enter open window/);
  });

  it("the smallest one still has the selected row and the keys", () => {
    for (const downs of [0, 1, 2]) {
      const shown = lines(after(everyday, ...Array(downs).fill("down")), 40, 10);
      assert.ok(
        shown.some((line) => line.startsWith("›")),
        shown.join("\n"),
      );
      assert.match(shown.join("\n"), /q quit/);
    }
  });

  it("too small: only says that it needs more room", () => {
    for (const [columns, rows] of [
      [39, 24],
      [100, 9],
    ] as const) {
      const shown = lines(after(everyday), columns, rows).join("\n");
      assert.match(shown, /needs more room/);
      assert.doesNotMatch(shown, /accounting/);
    }
    assert.deepEqual(lines(after(everyday), 5, 1), ["Portm"]);
  });

  it("a question is readable at the smallest size", () => {
    const shown = lines(after(held, "down", "down", "x"), 40, 10).join("\n");
    assert.match(shown, /Stop travel\?/);
    assert.match(shown, /process 61217/);
    assert.match(shown, /y stop it {3}esc keep it running/);
  });

  it("no line is ever too wide, whatever the names", () => {
    const strange = "a\x1b[31m\n\u202ebidi 日本語の名前 👩‍👩‍👧 é́ ".repeat(6);
    const worst: Status = {
      projects: [
        project("a".repeat(63), {
          dir: `${HOME}/${strange}`,
          ports: [
            [strange, 3000, 42000],
            ["admin", 13001, 42001],
            ["docs", 13002, 42002],
          ],
        }),
        ...Array.from({ length: 30 }, (_, i) => project(`${"b".repeat(50)}-${i}`)),
        project("c".repeat(63), { state: "stopped", dir: `/${strange}` }),
      ],
      ports: [3000, 13001, 13002, 13003, 13004, 13005].map((port, i) => ({
        port,
        holder: heldBy(strange, program({ command: strange, dir: `/${strange}`, pid: i + 1 })),
      })),
      plainLocalhost: [{ port: 3000, name: "a".repeat(63) }],
    };
    assertFits(initialState, "before the first read");
    assertFits(opened(worst), "the opening");
    assertFits(opened(everyday), "the opening, with art");
    assertFits(after(worst), "a project");
    assertFits(after(worst, "x"), "its question");
    assertFits(after(idle, "s", "down"), "everything");
    const toProgram = Array(31).fill("down");
    assertFits(after(worst, ...toProgram), "a program");
    assertFits(after(worst, ...toProgram, "x"), "its question");
    const toStopped = Array(40).fill("down");
    assertFits(after(worst, ...toStopped), "a stopped project");
    assertFits(after(worst, ...toStopped, "f"), "the forget question");
    for (const guessed of [true, false]) {
      const start = {
        command: [strange, "a b", "c".repeat(300)],
        cwd: `/${strange}`,
        guessed,
        from: "last" as const,
      };
      for (const state of ["stopped", "failed"] as const) {
        const one = ranBefore("d".repeat(63), { state, start, hasOutput: true, dir: "/d" });
        assertFits(after(status([one])), "how it starts");
        assertFits(after(status([one]), "enter"), "starting, or its question");
        const output = after(status([one]), "o");
        assertFits(output, "output that wasn't read yet");
        assertFits(showing(output, `${strange}\n${"日".repeat(500)}\n`), "output");
      }
    }
    assertFits(after(status([project("e", { state: "stopped" })])), "no command");
    assertFits(after(idle), "nothing runs");
    assertFits(after(worst, "/", ..."b".repeat(100)), "a long search");
    const named = status([project(strange), shop], { kind: "proxy" }, strange);
    assertFits(after(named), "a project whose name is no label");
    assertFits(after(named, "x"), "its question");
    assertFits({ ...after(worst), problem: strange }, "a problem");
    assertFits(after(status([], heldBy(strange))), "no projects, and a program");
  });
});

describe("worktrees, setup and extras", () => {
  const shown = (state: State, columns = 100, rows = 24) => lines(state, columns, rows).join("\n");

  it("fit at every size", () => {
    const strange = "a\x1b[31m\n\u202ebidi 日本語の名前 👩‍👩‍👧 é́ ".repeat(6);
    const scripts = [
      ...SCRIPTS,
      { name: strange, text: strange, command: ["bun", "run", strange] },
      ...Array.from({ length: 30 }, (_, i) => ({ name: `s${i}`, text: strange, command: [] })),
    ];
    const long = project("d".repeat(63), {
      of: "main",
      state: "stopped",
      branch: strange,
      lastRun: { command: [strange] },
    });
    const beside = [strange, "b"].map((name) => ({ name, state: "failed" }) as const);
    const broken = project("e", { branch: strange, beside, hasOutput: true });
    const many = Array.from({ length: 40 }, (_, i) =>
      project(`${"g".repeat(50)}-${i}`, { of: "main", state: "stopped", gone: true }),
    );
    const read = { ...status([long, ...many]), resume: [long.checkout.name] };
    const main = "m".repeat(63);
    const chosen = status([
      project(main, { state: "stopped", isMain: true, worktreeScript: strange }),
      project("w", {
        of: main,
        state: "stopped",
        worktreeChoice: { script: strange, main, isMissing: true },
      }),
    ]);
    for (const [what, state] of Object.entries({
      worktrees: after(worktrees, "down"),
      long: after(status([project("main"), long]), "down"),
      broken: after(status([broken, project("f")])),
      "its output": showing(after(status([broken]), "o"), `${strange} │ ${strange}\nb │ x`),
      resuming: after(read),
      gone: after(read, "down"),
      "all gone": after(read, "down", "c"),
      "one gone": after(read, "down", "f"),
      "stop all": after(evening, "X"),
      "for worktrees": after(chosen, "k"),
      "without that script": after(chosen, "j"),
      "the setup for worktrees": inSetup(after(chosen, "k"), scripts, "j", "w"),
      "before the scripts": press(after(read), key("e")).state,
      setup: inSetup(after(read), scripts),
      "its longest": inSetup(after(read), scripts, ..."jjjjjj"),
      "its end": inSetup(after(read), scripts, ...Array(40).fill("j")),
    }))
      assertFits(state, what);
  });

  it("say what worktrees start with, as in the examples", () => {
    const setup = (...keys: string[]) => inSetup(after(forWorktrees()), LOCAL_SCRIPTS, ...keys);
    assert.deepEqual(lines(setup()), example(39));
    assert.deepEqual(lines(setup("j", "j", "w")), example(40));
    assert.deepEqual(lines(after(forWorktrees("dev:local"), "right", "j")), example(41));
    assert.deepEqual(lines(after(forWorktrees("dev:local"), "right", "j", "j")), example(42));
    const main = shown(after(forWorktrees("dev:local")));
    assert.match(main, /with dev:convex\n/);
    assert.match(main, /\n {2}Worktrees 2 stopped\. They start with dev:local\n/);
  });

  it("the choice for worktrees has room on small screens too", () => {
    for (const [columns, rows] of [
      [100, 34],
      [80, 24],
      [60, 30],
    ] as const) {
      const setup = (...keys: string[]) =>
        shown(inSetup(after(forWorktrees()), LOCAL_SCRIPTS, ...keys), columns, rows);
      const before = setup();
      assert.match(before, /› dev +● Main, worktrees( |\n)/);
      assert.match(before, /choose\sanother\s+for\s+worktrees\s+with\s+w\./);
      assert.doesNotMatch(before, / w /, "it needs no mark of its own");
      const chosen = setup("j", "j", "w");
      assert.match(chosen, /\n {2}dev +● Main( +bun|\n)/);
      assert.match(chosen, /› dev:local +◆ In worktrees( |\n)/);
      assert.match(chosen, /worktree of shop instead of dev, without\s+what runs alongside\./);
      assert.match(chosen, / w not in worktrees/);
      assert.match(setup("j", "j"), /nor in its worktrees\.[\s\S]* w start in worktrees/);
      // The list stays where it is, whichever is selected.
      const at = (all: string) => all.split("\n").findIndex((each) => /^. dev:local/.test(each));
      assert.equal(at(before), at(chosen));

      const missing = shown(after(forWorktrees("dev:local"), "right", "j", "j"), columns, rows);
      assert.match(missing, /▲ shop’s worktrees start with dev:local, and this one/);
      assert.match(missing, /isn’t started with dev instead\. Press e to choose/);
      assert.doesNotMatch(missing, /enter start/);
    }
    const low = shown(after(forWorktrees("dev:local"), "right", "j", "j"), 60, 14);
    assert.match(low, /doesn’t have that script/, "that is said nowhere else");
  });

  it("the setup shows a choice for worktrees that is unusual", () => {
    const setup = (script: string, ...keys: string[]) =>
      shown(inSetup(after(forWorktrees(script)), LOCAL_SCRIPTS, ...keys));
    assert.match(setup("dev"), /● Main, worktrees [\s\S]* w let worktrees follow the main one/);
    assert.match(setup("dev:convex"), /dev:convex +\+ Alongside ◆ /);
    const gone = setup("gone", "k");
    assert.match(gone, /› gone +◆ In worktrees +not in this package\.json\n/);
    assert.match(gone, /choose {3}w not in worktrees {3}enter save/, "and nothing else");
    assert.doesNotMatch(shown(inSetup(after(bothChosen), SCRIPTS, "j", "w")), /◆|In worktrees/);
    assert.doesNotMatch(shown(inSetup(after(bothChosen, "down"), SCRIPTS, "j", "w")), /◆/);
  });

  it("a name that doesn't begin with its project's isn't shortened", () => {
    const read = status([bakery, project("other", { of: "bakery", state: "stopped" })]);
    assert.match(shown(after(read, "right")), /› ○ bakery .*\n {2}○ {3}other /);
  });

  it("the search shows full names", () => {
    assert.match(shown(after(worktrees, "/", ..."book")), /› ● bakery-bookings-004196 /);
  });

  it("the branch goes before the details do", () => {
    const state = after(worktrees, "down");
    assert.doesNotMatch(shown(state, 100, 18), /Branch/);
    assert.match(shown(state, 100, 18), /Folder/);
  });

  it("the details say what of the rest is there, and when one ended", () => {
    const one = (state: "running" | "ended" | "failed") =>
      shown(after(besideConvex(state), "down"));
    assert.match(one("running"), /› ● shop .*Ready {2}[\s\S]*Alongside dev:convex\n/);
    assert.match(one("ended"), /› ● shop .*Ready {2}[\s\S]*Alongside dev:convex ended\n/);
    const beside = [
      { name: "a", state: "failed" },
      { name: "b", state: "ended" },
      { name: "c", state: "failed" },
    ] as const;
    const read = status([project("shop", { beside: [...beside] })]);
    assert.match(
      shown(after(read)),
      /Ready, 2 failed[\s\S]*a and c ended with an error, b ended\n/,
    );
    assert.match(shown(after(besideConvex("failed"), "down", "/")), /ended with an error\n/);
  });

  it("a stopped worktree says when it would start as its project does", () => {
    const start = { command: ["make"], cwd: HOME, guessed: true, from: "main" } as const;
    const one = project("shop-fix", {
      of: "shop",
      state: "stopped",
      start: { ...start, command: ["make"], cwd: `${HOME}/Projects/shop/.claude/worktrees/fix` },
    });
    assert.match(shown(after(status([one]))), /Starts {4}make, as shop is started/);
  });

  it("the question about a guess names what starts with it", () => {
    const { start } = bakery;
    const one = { ...bakery, ...(start && { start: { ...start, extras: [CONVEX] } }) };
    assert.match(
      shown(after(status([one]), "enter")),
      /Start bakery with bun run dev, and dev:convex alongside\?/,
    );
  });

  it("a question names five gone ones, and the one about a single one is about its disk", () => {
    const gone = (i: number) => project(`gone-${i}`, { state: "stopped", gone: true });
    const read = status(Array.from({ length: 8 }, (_, i) => gone(i + 1)));
    assert.match(shown(after(read), 60), /c forget all 8 gone/);
    assert.match(shown(after(read, "c")), /gone-1, gone-2, gone-3, gone-4, gone-5 and 3 more\n/);
    const both = status([gone(1), gone(2)]);
    assert.match(shown(after(both)), /c forget both gone {3}/);
    assert.match(shown(after(beside(shopStopped), "X")), /Stop both projects\?/);
    const single = shown(after(read, "s", "f"));
    assert.match(single, /on a disk that isn’t plugged in/);
    assert.doesNotMatch(single, /own files stay/);
  });

  it("one that ran before is one, and names that don't fit are counted", () => {
    const one = shown(after({ ...idle, resume: ["gallery"] }));
    assert.match(one, /This ran before:\n {2}gallery\n\n {2}r starts it again\./);
    assert.match(one, /r start that one/);
    const names = idle.projects.map(({ checkout }) => checkout.name);
    assert.match(shown(after({ ...idle, resume: names }), 60), / and \d+ more\n\n {2}r starts/);
  });

  it("what ran before stays above the list, whole or not at all", () => {
    const old = Array.from({ length: 60 }, (_, i) => ranBefore(`old-${i}`));
    const state = after(
      { ...status(old), resume: ["old-1", "old-2"] },
      "s",
      ...Array(59).fill("j"),
    );
    assert.match(shown(state), /These 2 ran before:\n {2}old-1 and old-2\n[\s\S]*› ○ old-59 /);
    for (let rows = 10; rows < 40; rows += 1) {
      const all = shown(state, 100, rows);
      assert.equal(/r starts them again\./.test(all), /old-1 and old-2/.test(all), `${rows} rows`);
      assert.match(all, /› ○ old-59 /);
    }
  });

  it("the setup says what each script does, and leaves out what it runs when narrow", () => {
    const state = inSetup(after(bothChosen), SCRIPTS);
    assert.match(shown(state), /Starts when you start shop\./);
    assert.match(shown(state), /↑↓ choose {3}enter save {3}esc cancel$/, "it is the main one");
    assert.match(shown(inSetup(after(bothChosen), SCRIPTS, ..."jj")), /Doesn’t start with shop\./);
    assert.doesNotMatch(shown(state, 79), /Runs|--filter/);
    assert.match(shown(state, 79), /dev:convex +\+ Alongside/);
  });

  it("the setup of a worktree only says what is so of its project", () => {
    const build = shown(inSetup(after(bothChosen, "right", "down"), SCRIPTS, ..."jj"));
    assert.match(build, /This is a worktree of shop[\s\S]*If build changes something shared/);
    assert.doesNotMatch(build, /taken over/, "shop doesn't start that");
  });

  it("the scripts scroll with the selection, below their heading", () => {
    const scripts = Array.from({ length: 40 }, (_, i) => ({
      name: `script-${String(i).padStart(2, "0")}`,
      text: "true",
      command: ["bun", "run", `script-${i}`],
    }));
    for (let at = 0; at < 40; at += 1) {
      const all = shown(inSetup(after(status([bakery])), scripts, ...Array(at).fill("down")));
      assert.match(all, new RegExp(`› script-${String(at).padStart(2, "0")}`));
      assert.match(all, /\n {2}Script +Starts +Runs\n/);
      const count = (pattern: RegExp) => Number(pattern.exec(all)?.[1] ?? 0);
      const visible = all.match(/^[› ] script-\d\d {3}/gm)?.length ?? 0;
      assert.equal(count(/↑ (\d+) more/) + visible + count(/↓ (\d+) more/), 40, all);
    }
  });
});

describe("a list longer than its room", () => {
  const many = status(
    Array.from({ length: 40 }, (_, i) => project(`project-${String(i).padStart(2, "0")}`)),
  );

  it("scrolls with the selection and says how many there are above and below", () => {
    for (let at = 0; at < 40; at += 1) {
      const shown = lines(after(many, ...Array(at).fill("down")));
      const selected = shown.find((line) => line.startsWith("›"));
      assert.match(selected ?? "", new RegExp(`project-${String(at).padStart(2, "0")}`));
      const above = Number(/↑ (\d+) more above/.exec(shown.join("\n"))?.[1] ?? 0);
      const below = Number(/↓ (\d+) more below/.exec(shown.join("\n"))?.[1] ?? 0);
      const visible = shown.filter((line) => /● project/.test(line)).length;
      assert.equal(above + visible + below, 40, shown.join("\n"));
      assert.match(shown[4] ?? "", /Running +Port +Status/);
      assert.equal(shown.length, 24);
    }
  });
});

describe("the line at the top", () => {
  const top = (read: Status) => lines(after(read))[2];

  it("says where plain localhost goes", () => {
    assert.equal(top(everyday), "  localhost:3000  goes to accounting");
    assert.equal(top(status([shop])), "  localhost:3000  shows the project list");
    const stopped = status([shop, bakery], { kind: "proxy" }, "bakery");
    assert.equal(top(stopped), "  localhost:3000  shows the project list");
    const itself = status([shop], { kind: "project", name: "shop" });
    assert.equal(top(itself), "▲ localhost:3000  is used by shop itself");
    assert.match(top(status([shop], { kind: "nobody" })) ?? "", /^▲ localhost:3000 {2}doesn’t/);
  });

  it("a port held by something that macOS doesn't show has a line and no row", () => {
    const shown = lines(after(unseen, "down", "down", "down"));
    assert.equal(shown[2], "▲ localhost:3000  is held by another user’s program");
    assert.doesNotMatch(shown.join("\n"), /outside Portmates|Holds the port/);
    assert.match(shown.join("\n"), /› ● shop/, "the last row");
    // Also when only a stopped project would use it.
    const idle = status([bakery], { kind: "unknown" });
    assert.match(top(idle) ?? "", /^▲ localhost:3000 {2}is held by another/);
    assert.equal(lines(after(unseen), 40)[2], "▲ localhost:3000  is held by another us…");
    assertFits(after(unseen), "a port held by something unknown");
  });

  it("isn't there for a port that nobody uses", () => {
    assert.doesNotMatch(lines(after(status([bakery], { kind: "nobody" }))).join("\n"), /localhost/);
  });

  it("is there per port, each with its own project", () => {
    const plain = (name: string) => [{ port: 3000, name }];
    const salon = project("salon", {
      ports: [
        ["web", 3000, 42010],
        ["admin", 3001, 42011],
      ],
    });
    const read: Status = {
      projects: [shop, salon],
      ports: [
        { port: 3000, holder: { kind: "proxy" } },
        { port: 3001, holder: { kind: "proxy" } },
        { port: 3005, holder: { kind: "proxy" } },
      ],
      plainLocalhost: plain("shop"),
    };
    const shown = lines(after(read, "down"));
    assert.deepEqual(shown.slice(2, 5), [
      "  localhost:3000  goes to shop",
      "  localhost:3001  shows the project list",
      "",
    ]);
    assert.match(shown.join("\n"), /› ● salon +3000 3001 +Ready/);
    assert.match(shown.join("\n"), /Address {3}http:\/\/salon\.localhost:3000 {2}web\n/);
    assert.match(shown.join("\n"), /\n {12}http:\/\/salon\.localhost:3001 {2}admin\n/);
    assert.match(lines(after(read, "down"), 60).join("\n"), /salon +3000 \+1 +Ready/);
    const both = { ...read, plainLocalhost: [{ port: 3001, name: "salon" }, ...plain("shop")] };
    assert.deepEqual(lines(after(both)).slice(2, 4), [
      "  localhost:3000  goes to shop",
      "  localhost:3001  goes to salon",
    ]);
  });
});

describe("details", () => {
  it("one program on two ports is one row, and its question names both", () => {
    const by = program();
    const read: Status = {
      projects: [shop],
      ports: [3000, 3001].map((port) => ({ port, holder: heldBy("travel", by) })),
    };
    const shown = lines(after(read, "down", "x")).join("\n");
    assert.equal(shown.split("Holds the port").length, 2);
    assert.match(shown, /This frees ports 3000 and 3001 for/);
  });

  it("the forget question says what goes and what stays", () => {
    const shown = lines(after(status([bakery]), "f")).join("\n");
    assert.match(shown, /Forget bakery\?/);
    assert.match(shown, /browser profile is deleted, with every sign-in/);
    assert.match(shown, /own files stay, in ~\/Projects\/bakery/);
    assert.match(shown, /y forget it {3}esc keep it/);
  });

  it("only offers what the selected row can do", () => {
    const keys = (state: State) => lines(state).at(-1);
    assert.match(lines(after(everyday)).at(-2) ?? "", /u stop sending localhost:3000 here/);
    assert.equal(
      keys(after(status([bakery]))),
      "  enter start   e setup   f forget   / search   q quit",
    );
    const unknown = status([project("new", { state: "stopped" })]);
    assert.equal(keys(after(unknown)), "  e setup   f forget   / search   q quit", "no l either");
    assert.match(keys(after(idle)) ?? "", /s show all/);
    assert.match(keys(after(idle, "s")) ?? "", /s show fewer/);
    assert.equal(
      keys(after(everyday, "/", ..."gall")),
      "  ↑↓ choose   enter start   esc clear search",
    );
  });

  it("a long message is shown above the keys, whole", () => {
    const action = { kind: "stopProject", checkout: shop.checkout } as const;
    const reason = `shop is still running after 15 seconds. ${"More words. ".repeat(8)}The end.`;
    const shown = lines(withResult(after(everyday), action, reason));
    const from = shown.findIndex((line) => line.startsWith("▲ shop is still running"));
    assert.match(shown.slice(from, -2).join("\n"), /The end\.$/);
    assert.match(shown.at(-1) ?? "", /q quit/);
  });

  it("a failed read keeps the last state and says why", () => {
    const shown = lines({ ...after(everyday), problem: "Reading failed: no lsof" });
    assert.match(shown.join("\n"), /accounting/);
    assert.equal(shown.at(-3), "▲ Reading failed: no lsof");
  });

  it("what is being stopped says so", () => {
    const state = after(everyday, "x", "y");
    assert.match(lines(state).join("\n"), /› ◌ accounting +3000 +Stopping/);
    const again = withStatus(state, everyday);
    assert.match(lines(again).join("\n"), /Stopping/, "until the stop is done");
  });
});

describe("words", () => {
  it("durations", () => {
    const minute = 60_000;
    const cases: [number, string][] = [
      [-5, "0s"],
      [6_900, "6s"],
      [38 * minute, "38m"],
      [134 * minute, "2h 14m"],
      [302 * minute, "5h 02m"],
      [(3 * 24 + 4) * 60 * minute, "3d 04h"],
    ];
    for (const [ms, expected] of cases) assert.equal(duration(ms), expected);
  });

  it("how long ago, by the date from a day on", () => {
    const at = (day: number, hour: number) => new Date(2027, 2, day, hour).getTime();
    const now = at(10, 9);
    const cases: [number, string][] = [
      [now - 5000, "5 seconds ago"],
      [now - 60_000, "1 minute ago"],
      [at(10, 7), "2 hours ago"],
      [at(9, 10), "23 hours ago"],
      [at(9, 8), "yesterday"],
      [at(8, 23), "2 days ago"],
      [at(1, 9), "9 days ago"],
      [now + 5000, "0 seconds ago"],
    ];
    for (const [then, expected] of cases) assert.equal(ago(then, now), expected);
  });

  it("the command to run it again can be pasted into a shell", () => {
    assert.equal(shellPath("~/Projects/travel"), "~/Projects/travel");
    assert.equal(shellPath("~/My $(rm) it's"), `~/'My $(rm) it'\\''s'`);
  });

  it("a name that is too long keeps its start and end, with the match underlined", () => {
    const name = "shop-with-a-really-long-worktree-name-parity-8bb141";
    const state = after(status([project(name)]), "/", ..."8bb");
    const row = draw(state, { columns: 60, rows: 24, homeDir: HOME, now: NOW }).find(
      (line) => line.selected,
    );
    const shown = row?.spans.map((span) => span.text).join("") ?? "";
    assert.match(shown, /^› ● shop-with-.*….*parity-8bb141 {2}3000/);
    assert.deepEqual(
      row?.spans.filter((span) => span.underline).map((span) => span.text),
      ["8bb"],
    );
  });
});

describe("colours", () => {
  const drawn = draw(after(everyday, "x"), { columns: 100, rows: 24, homeDir: HOME, now: NOW });

  const codes = (color: boolean, tint: string | null): string[] => {
    const painted = drawn.map((line) => paint(line, 100, color, tint)).join("");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what terminals read.
    const found = [...painted.matchAll(/\x1b\[([\d;]*)m/g)];
    return [...new Set(found.flatMap(([, code = ""]) => code.split(";")))].sort();
  };

  it("only the terminal's own cyan, yellow and red, and no tint without its colours", () => {
    assert.deepEqual(codes(true, null), ["0", "1", "2", "31", "33", "36"]);
  });

  it("none without colour, also when the tint is known", () => {
    assert.deepEqual(codes(false, "48;5;236"), ["0", "1", "2"]);
  });

  it("the tint lies a little from the background towards the text", () => {
    assert.equal(tintCode([255, 255, 255], [0, 0, 0], true), "48;2;31;31;31");
    assert.equal(tintCode([255, 255, 255], [0, 0, 0], false), "48;5;234");
    assert.equal(tintCode([0, 0, 0], [255, 255, 255], true), "48;2;224;224;224");
  });
});

it("gallery keeps its own port in the list", () => {
  const shown = lines(after(status([gallery]))).join("\n");
  assert.match(shown, /Stopped +Port +Status[\s\S]*› ○ gallery +3005 +Stopped/);
});

describe("how a stopped project starts", () => {
  const shown = (one: ReturnType<typeof project>, columns = 100) =>
    lines(after(status([one])), columns).join("\n");

  it("says how to do it by hand, or that the folder is gone", () => {
    const unknown = shown(project("new", { state: "stopped" }));
    assert.match(unknown, /Start it {2}portmates run -- <its dev command>, in that folder/);
    const gone = shown(project("gone", { state: "stopped", lastRun: {} }));
    assert.match(gone, /Start it {2}Not possible: the folder it ran in is gone/);
    assert.doesNotMatch(unknown + gone, /enter/);
    assert.match(gone, /Nothing is running\. Choose a project below to see how to start it\./);
  });

  it("names another folder than the project's own", () => {
    const start = {
      command: ["npm", "start"],
      cwd: `${HOME}/Projects/mono/apps/web`,
      guessed: false,
      from: "last" as const,
    };
    const one = ranBefore("mono", { start });
    assert.match(shown(one), /Starts {4}npm start, in ~\/Projects\/mono\/apps\/web/);
  });

  it("the question has the whole command, and the folder when that isn't above it", () => {
    const command = ["node", "--import", "a b.js", "x".repeat(150)];
    const cwd = `${HOME}/Projects/long`;
    const one = ranBefore("long", { start: { command, cwd, guessed: true, from: "package" } });
    const whole = lines(after(status([one]), "enter"))
      .join("")
      .replace(/\s+/g, "");
    assert.ok(whole.includes(`Startlongwithnode--import'ab.js'${"x".repeat(150)}?`), whole);
    const small = lines(after(status([bakery]), "enter"), 100, 10).join("\n");
    assert.match(small, /Start bakery with bun run dev in ~\/Projects\/bakery\?/);
  });

  it("commands are shown as they would be typed", () => {
    assert.equal(typed(["next", "dev", "-p", "{3000}"]), "next dev -p {3000}");
    assert.equal(
      typed(["sh", "-c", "a && it's", "", "~/x", "A=b"]),
      "sh -c 'a && it'\\''s' '' '~/x' A=b",
    );
  });

  it("the search has no key for the output, so it isn't named there", () => {
    const shown = lines(after(status([shopFailed]), "/")).join("\n");
    assert.match(shown, /Ended with an error 5 seconds ago\n/);
  });

  it("without the end of a failed run, says when it started", () => {
    const failed = shown(ranBefore("shop", { state: "failed", hasOutput: true }));
    assert.match(failed, /Ended with an error, started 20 minutes ago\. Press o to see why\./);
    assert.doesNotMatch(shown(ranBefore("shop", { state: "failed" })), /Press o/);
  });

  it("ports with five digits stay apart from the status, also in a narrow window", () => {
    const ports = [13001, 13002, 13003].map((port) => ["web", port, 42000] as const);
    const many = project("many", { ports: ports.map((each) => [...each]) });
    assert.match(shown(many, 60), /many +13001\+2 Ready/);
    assert.match(shown(many), /many +13001 \+2 +Ready/);
  });

  it("says so while it starts, and where a running one was started", () => {
    const state = after(idle, "enter");
    assert.match(lines(state).join("\n"), /› ◌ shop +3000 +Starting/);
    assert.match(shown(shop), /Server {4}127\.0\.0\.1:42003, started in the background/);
    const inTerminal = project("shop");
    assert.match(shown(inTerminal), /Server {4}127\.0\.0\.1:42000, in a terminal/);
    assert.match(shown(inTerminal, 60), /Started {3}1 minute ago, in a terminal/);
  });

  it("many stopped ones don't push out what runs", () => {
    const old = Array.from({ length: 60 }, (_, i) => ranBefore(`old-${i}`));
    const read = status([shop, ...old], heldBy("travel"));
    const text = lines(after(read)).join("\n");
    assert.match(text, /› ● shop[\s\S]*▲ travel[\s\S]*○ old-2 .*\n {2}↓ 57 more below/);
    assert.match(lines(after(read, "s")).join("\n"), /› ● shop[\s\S]*▲ travel[\s\S]*more below/);
  });

  it("Failed is red", () => {
    const drawn = draw(after(status([shopFailed])), {
      columns: 100,
      rows: 24,
      homeDir: HOME,
      now: NOW,
    });
    const red = drawn.flatMap(({ spans }) => spans).filter(({ color }) => color === "red");
    assert.deepEqual(
      red.map(({ text }) => text.trim()),
      ["✕", "Failed"],
    );
  });
});

describe("wrong ports, moving and what nobody uses", () => {
  const shown = (state: State, columns = 100, rows = 24) => lines(state, columns, rows).join("\n");
  const drawn = (state: State) =>
    draw(state, { columns: 100, rows: 24, homeDir: HOME, now: NOW }).flatMap(({ spans }) => spans);
  const found = (more: Partial<WrongPort>) => {
    const [, project] = wrongPort.projects;
    assert.ok(project?.wrongPort);
    return withProject(wrongPort, { ...project, wrongPort: { ...project.wrongPort, ...more } });
  };

  it("fit at every size", () => {
    const strange = "a\x1b[31m\n\u202ebidi 日本語の名前 👩‍👩‍👧 é́ ".repeat(6);
    assertFits(after(wrongPort, "down"), "another port");
    const worst = found({
      expected: [3000, 3001, 3002],
      found: [5100, 5101, 5102, 5103],
      file: `/${strange}/portmates.json`,
      config: `{ "name": "${strange}" }`,
      shared: true,
      isGuess: true,
    });
    assertFits(after(worst, "down"), "several other ports");
    assertFits(after(outside, "down", "down"), "a program that can be moved");
    assertFits(after(outside, "down", "down", "m"), "its question");
    assertFits(refusedStart(), "no packages");
    const { state, action } = press(after(withBare, "down", "right", "down"), key("enter"));
    assert.ok(action);
    assertFits(withResult(state, action, strange, strange), "a strange command");
    assertFits(after(unused, "down"), "not used");
    assertFits(after(keptOn, "down"), "kept on");
    assertFits(after(idleStopped, "down", "down"), "stopped for it");
  });

  it("narrow, the port to write and the command to run are still there in whole", () => {
    const wrong = shown(after(inFile, "down"), 60);
    assert.match(wrong, /recipe-book +3000 +On port 5100/);
    assert.match(wrong, /\{ "apps": \{ "web": \{ "port": 5100 \} \} \}/);
    assert.match(shown(refusedStart(), 60), /^ {2}bun install --frozen-lockfile$/m);
    assert.match(shown(after(outside, "down", "down", "m"), 60), /^ {2}bun run dev$/m);
    assert.match(
      shown(after(unused, "down"), 60),
      /Unused +for 3 hours\. It stops by itself in 1 hour\./,
    );
  });

  it("in a small terminal, what puts the port right goes after the lines about other ports", () => {
    const explained = (columns: number, rows: number) =>
      /\{ "port": 5100 \} \} \}/.test(shown(after(inFile, "down"), columns, rows));
    assert.deepEqual(
      [explained(100, 24), explained(60, 24), explained(60, 20), explained(80, 17)],
      [true, true, true, true],
    );
    assert.match(shown(after(inFile, "down"), 40, 10), /^› ▲ recip\S+ +3000 +On port 5100$/m);
  });

  it("only the reason is red, and the command stands out without colour too", () => {
    const spans = drawn(refusedStart());
    const command = spans.find(({ text }) => text.includes("bun install"));
    assert.deepEqual([command?.bold, command?.color], [true, undefined]);
    assert.equal(spans.find(({ text }) => /not started/.test(text))?.color, "red");
    const question = drawn(after(outside, "down", "down", "m"));
    const title = question.find(({ text }) => /Move travel/.test(text));
    assert.deepEqual([title?.bold, title?.color], [true, undefined]);
  });

  it("several ports are a guess, and the main checkout's file is named as that", () => {
    const text = shown(
      after(
        found({ expected: [3000, 3001], found: [5100, 5101], shared: true, isGuess: true }),
        "down",
      ),
    );
    assert.match(text, /On other ports/);
    assert.match(
      text,
      /answers on ports 5100 and 5101, but Portmates expects it on 3000 or 3001\./,
    );
    assert.match(text, /main checkout’s, which its worktrees\s+use too/);
    assert.match(text, /Check which port belongs to which app first/);
    assert.doesNotMatch(shown(after(wrongPort, "down")), /Check which|main checkout/);
  });

  it("says when it stops, and nothing where that isn't known", () => {
    const line = (more: Partial<Status>, since?: number) => {
      const read = { ...unused, ...more };
      const projects = read.projects.map((each) =>
        each.checkout.name === "gallery" && since !== undefined
          ? { ...each, unusedSince: NOW - since }
          : each,
      );
      return /(?:Unused|Stays on) .*/.exec(shown(after({ ...read, projects }, "down")))?.[0];
    };
    const HOUR = 3_600_000;
    assert.equal(line({}, 2.5 * HOUR), "Unused    for 2 hours. It stops by itself in 1h 30m.");
    assert.equal(line({}, 3.75 * HOUR), "Unused    for 3 hours. It stops by itself in 15 minutes.");
    assert.equal(line({}, 4 * HOUR), "Unused    for 4 hours. It stops by itself any moment now.");
    assert.equal(
      line({ idleHours: 0.5 }, HOUR / 3),
      "Unused    for 20 minutes. It stops by itself in 10 minutes.",
    );
    assert.equal(line({ idleHours: 0 }), undefined);
    const { idleHours: _, ...older } = unused;
    assert.doesNotMatch(shown(after(older, "down")), /Unused|i keep/);
    assert.doesNotMatch(shown(after({ ...keptOn, idleHours: 0 }, "down")), /Stays on|i let/);
    assert.doesNotMatch(shown(after(everyday, "down")), /Unused|Stays on/);
  });

  it("a stop without the hours, as from an earlier version, only says why", () => {
    const old = ranBefore("shop", {
      lastRun: { startedAt: 1, endedAt: NOW - 3_600_000, idle: true },
    });
    assert.match(
      shown(after(status([old]))),
      /Last run {2}Stopped 1 hour ago, because nobody used it/,
    );
  });
});

describe("what a project uses", () => {
  const shown = (read: Status, columns = 100, rows = 24) =>
    lines(after(read), columns, rows).join("\n");
  const one = (memory: number, cpu: number | null) =>
    status([project("shop", { usage: uses(memory, cpu) })]);

  it("has columns only when something was measured, and only as many as fit", () => {
    const without = status([project("shop", { usage: null })]);
    for (const columns of [60, 80, 100]) {
      assert.doesNotMatch(shown(without, columns), /Memory|CPU|Uses/, `${columns}`);
    }
    assert.match(shown(without), /Port {6}Status {14}Running for/, "as wide as ever");
    assert.match(shown(one(412, 2), 90), /Memory {4}CPU {3}Running for\n› ● shop .* 412 MB {5}2%/);
    assert.match(shown(one(412, 2), 89), /Memory {3}Running for\n/);
    assert.match(shown(one(412, 2), 80), /Uses {6}412 MB of memory, 2% CPU, with everything it/);
    assert.match(shown(one(412, 2), 79), /Port {4}Status\n[\s\S]*Uses {6}412 MB of memory, 2% CPU/);
    assert.match(shown(one(412, 2), 40, 30), /Uses {6}412 MB of memory, 2% CPU\n/);
    assert.doesNotMatch(shown(one(412, 2)), /Uses/, "the list says it all");
  });

  it("nothing moves when a measurement goes missing, or everything stops", () => {
    const branch = "main";
    const known = status([project("shop", { usage: uses(412, 2), branch }), gallery]);
    const missing = status([project("shop", { usage: null, branch }), gallery]);
    const none = status([gallery]);
    const at = (state: State, columns: number) => lines(state, columns, 26);
    for (const columns of [60, 80, 100]) {
      const before = at(after(known), columns);
      const now = at(withStatus(after(known), missing), columns);
      // Only the numbers differ, and the row and the details stay where they were.
      const without = before.map((line) =>
        line
          .replace(/^( {2}Uses {6}).*/, "$1…")
          .replace("412 MB", "     …")
          .replace("2%", " …"),
      );
      assert.deepEqual(now, without, `${columns}`);
      assert.match(now.join("\n"), columns < 90 ? /Uses {6}…\n/ : /Ready +… +… {3}1m\n/);
    }
    const stopped = at(withStatus(after(known), none), 100).join("\n");
    assert.match(stopped, /Stopped +Port +Status +Memory +CPU +Running for\n/);
    const first = at(after(missing), 100).join("\n");
    assert.doesNotMatch(first, /Memory|…/, "never measured");
  });

  it("a program and a stopped project have none", () => {
    const read = status([shop, gallery], heldBy("travel"));
    const row = (name: string) =>
      shown(read)
        .split("\n")
        .find((line) => line.includes(name)) ?? "";
    assert.match(row("▲ travel"), /Holds the port +5h 02m$/);
    assert.match(row("○ gallery"), /Stopped$/);
  });

  it("rounds as people say it, and has no CPU until that was measured twice", () => {
    const cases: [number, number | null, string][] = [
      [0.4, 0, "0 MB 0%"],
      [96.4, null, "96 MB …"],
      [999, 99.6, "999 MB 100%"],
      [1000, 117.5, "1.0 GB 118%"],
      [1229, 4, "1.2 GB 4%"],
      [10_180, 4, "9.9 GB 4%"],
      [10_200, 1400, "10 GB 1400%"],
      [131_072, 4, "128 GB 4%"],
    ];
    for (const [memory, cpu, expected] of cases) {
      const row =
        shown(one(memory, cpu))
          .split("\n")
          .find((line) => line.startsWith("›")) ?? "";
      const [, found = ""] = /Ready +(.*?) {2,3}1m$/.exec(row) ?? [];
      assert.equal(found.replace(/ +/g, " "), expected);
    }
    assert.match(shown(one(96, null), 80), /Uses {6}96 MB of memory, with everything/);
  });

  it("goes together with the branch, before the other details", () => {
    const read = status([project("shop", { branch: "main" }), ...idle.projects]);
    assert.match(shown(read, 80, 24), /Branch[\s\S]*Uses/);
    const short = shown(read, 80, 18);
    assert.doesNotMatch(short, /Branch|Uses/);
    assert.match(short, /Folder/);
  });
});

describe("stopped worktrees", () => {
  const shown = (state: State, columns = 100, rows = 34) => lines(state, columns, rows).join("\n");
  const main = after(families, ...TO_BAKERY);

  it("fit at every size, folded, open and in the question", () => {
    const lost = project("lost", { state: "stopped", gone: true });
    const many = status(
      Array.from({ length: 60 }, (_, i) => ranBefore(`${"long-".repeat(12)}${i}`, { of: "x" })),
    );
    const all = { ...many, finished: finishedIn(many.projects, "a-main-branch-with-a-long-name") };
    for (const [what, state] of Object.entries({
      main,
      family: after(families, "j", "j"),
      open: after(families, ...TO_BAKERY, "right", "j", "j"),
      question: after(families, "c"),
      both: after({ ...families, projects: [...families.projects, lost] }, "c"),
      many: after(all),
      "many, open": after(all, "right", "j"),
      "about many": after(all, "c"),
    }))
      assertFits(state, what);
  });

  it("the small sizes keep the selected line, the number and the keys", () => {
    for (const [columns, rows] of [
      [80, 24],
      [60, 30],
      [80, 14],
    ] as const) {
      const at = shown(main, columns, rows);
      const what = `${columns} × ${rows}`;
      assert.match(at, /\n› ○ bakery {2}6 worktrees +3000 +Stopped, unused/, what);
      assert.match(at, /→ show its worktrees/, what);
      assert.match(at, /c clear 5 finished/, what);
      const asked = shown(press(main, key("c")).state, columns, rows);
      assert.match(asked, /Forget 5 finished worktrees\?[\s\S]*gift-cards\n/, what);
      assert.match(asked, /folders\s+and\s+branches\s+stay\./, what);
      assert.match(asked, /y forget them {3}esc keep them$/, what);
    }
    assert.match(
      shown(main, 80, 24),
      /Worktrees 6 stopped\. 5 are finished: their work is in main/,
    );
  });

  it("the number gives way before the name does, and goes when there is no room", () => {
    const long = (length: number) => {
      const name = "n".repeat(length);
      const read = status([ranBefore(name), ranBefore("other", { of: name })]);
      return (
        shown(after(read), 60, 24)
          .split("\n")
          .find((line) => line.startsWith("›")) ?? ""
      );
    };
    assert.match(long(10), /○ n{10} {2}1 worktree /);
    assert.match(long(40), /○ n+…n+ {2}1 worktree /);
  });

  it("a single one, and a family without its project, read well", () => {
    const one = status([shop, ...bakeryWorktrees.slice(5)]);
    const known = { ...one, finished: finishedIn(bakeryWorktrees) };
    const state = after(known, "j");
    assert.match(shown(state), /› ○ 1 worktree of bakery {2}1 finished +3000 /);
    assert.match(shown(state), /\n {2}1 worktree of bakery\n {2}Name {6}gift-cards\n/);
    assert.match(shown(state), /Worktrees 1 stopped\. 1 is finished: its work is in main\n/);
    assert.match(shown(state), /→ show this worktree {3}/);
    assert.match(shown(state), /c clear 1 finished/);
    const asked = shown(press(state, key("c")).state);
    assert.match(asked, /Forget 1 finished worktree\?\n {2}bakery: gift-cards\n/);
    assert.match(asked, /deletes its sign-ins and kept output\. Its folder and branch stay\./);
    assert.match(asked, /y forget it {3}esc keep it$/);
  });

  it("says why when the work was pushed and the remote branch is gone", () => {
    const finished = finishedIn(bakeryWorktrees.slice(5), null);
    const read = { ...families, finished };
    const why =
      /Finished {2}Its work was pushed and its remote branch is gone, and nothing in it is/;
    assert.match(shown(after(read, ...TO_BAKERY, "right", ..."jjjjjj")), why);
    // With other reasons beside it, the project's details only give the number.
    const both = new Map([...finished, ...finishedIn(bakeryWorktrees.slice(1, 2))]);
    const details = shown(after({ ...families, finished: both }, ...TO_BAKERY));
    assert.match(details, /Worktrees 6 stopped\. 2 are finished\n/);
  });

  it("tells the finished ones from those whose folder is gone", () => {
    const lost = ["x", "y"].map((name) => project(name, { state: "stopped", gone: true }));
    const read = { ...families, projects: [...families.projects, ...lost] };
    assert.match(shown(after(read)), /c clear 5 finished and 2 gone/);
    const asked = shown(after(read, "c"));
    assert.match(asked, /Forget 5 finished worktrees and 2 projects whose folders are gone\?\n/);
    assert.match(asked, /\n {2}Finished, of bakery: order-form/);
    assert.match(asked, /\n {2}Folder gone: x and y\n/);
    assert.match(asked, /It never touches a folder or a branch\./);
  });

  it("names as many of them as there is room for, and says how many more there are", () => {
    const names = Array.from({ length: 300 }, (_, i) => ranBefore(`shop-fix-${i}`, { of: "shop" }));
    const read = { ...status(names), finished: finishedIn(names) };
    for (const [columns, rows] of [
      [100, 34],
      [80, 24],
      [80, 14],
    ] as const) {
      const found = /shop: ([\s\S]*?)\s+and\s+(\d+)\s+more\n/.exec(
        shown(after(read, "c"), columns, rows),
      );
      const named = found?.[1]?.split(",").length ?? 0;
      assert.ok(named > 0);
      assert.equal(named + Number(found?.[2]), 300);
    }
  });
});

describe("the ones whose folder is gone", () => {
  const gone = (name: string) => project(name, { state: "stopped", gone: true, lastRun: {} });
  const shown = (state: State, columns = 100, rows = 24) => lines(state, columns, rows).join("\n");

  it("take no place of the eight that are listed", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const all = shown(
      after(status([shop, ...names.flatMap((name) => [gone(`gone-${name}`), ranBefore(name)])])),
      100,
      30,
    );
    for (const name of names.slice(0, 8)) assert.match(all, new RegExp(`○ ${name} `));
    assert.match(all, /1 more stopped\n {2}✕ 9 whose folder is gone: gone-a, /);
    assert.doesNotMatch(all, /○ i /);
  });

  it("are named as far as there is room", () => {
    const some = (length: number, columns: number) => {
      const read = status([shop, ...Array.from({ length }, (_, i) => gone(`worktree-${i}-long`))]);
      return / {2}✕ (.*)\n/.exec(shown(after(read), columns))?.[1];
    };
    assert.equal(some(1, 100), "1 whose folder is gone: worktree-0-long");
    assert.match(some(9, 60) ?? "", /^9 whose folder is gone: worktree-0-long and 8 more$/);
    assert.equal(some(9, 45), "9 whose folder is gone");
  });

  it("have the title of their group when nothing else is stopped", () => {
    assert.match(shown(after(status([shop, gone("a")]))), /\n\n {2}Stopped\n {2}✕ 1 whose folder/);
    const only = shown(after(status([gone("a")])));
    assert.match(only, /\n {2}Stopped\n {2}✕ 1 whose folder is gone: a\n/);
    assert.match(only, /c forget 1 gone/);
    assert.doesNotMatch(only, /Choose a project/, "there is none to choose");
  });

  it("the search and s show them as rows", () => {
    assert.match(
      shown(after(withGone, "/", ..."grid")),
      /› ✕ bakery-photo-grid +3000 +Folder gone/,
    );
    assert.doesNotMatch(shown(after(withGone, "s")), /whose folder is gone:/);
  });
});

describe("plain localhost on each port", () => {
  const shown = (read: Status, columns = 100, rows = 24) =>
    lines(after(read, "down"), columns, rows).join("\n");

  it("the last line has the ports that there is no room for", () => {
    assert.match(shown(manyPorts, 60), /\n {2}3 more: 4321, 5173 and 8787\n/, "too long for more");
    assert.match(shown(manyPorts, 100, 40), /localhost:8787 {2}shows the project list/);
    const [first, ...others] = manyPorts.ports;
    assert.ok(first);
    const held = { ...manyPorts, ports: [{ ...first, holder: heldBy("a") }, ...others] };
    held.ports[5] = { port: 8787, holder: heldBy("b", program({ pid: 7 })) };
    assert.match(
      shown(held),
      /▲ localhost:3000 .*\n▲ localhost:8787 .*\n.*\n {2}3 more: 3002 shows/,
    );
    for (const each of held.ports) each.holder = { kind: "unknown" };
    assert.match(shown(held), /3 more: 4321 is held, 5173 is held, 8787 is held/);
  });

  it("the details say which address it also is, unless something else has the port", () => {
    const address = (read: Status, columns = 100) =>
      /Address {3}(.*)/.exec(lines(after(read), columns).join("\n"))?.[1];
    assert.equal(address(everyday), "http://accounting.localhost:3000, and plain localhost:3000");
    assert.equal(address(everyday, 66), "http://accounting.localhost:3000, and plain localhost");
    assert.equal(address(everyday, 45), "http://accounting.localhost:3000");
    const [port] = everyday.ports;
    const taken = { ...everyday, ports: [{ port: port?.port ?? 0, holder: heldBy("x") }] };
    assert.equal(address(taken), "http://accounting.localhost:3000");
  });

  it("the key names the port, or how many", () => {
    assert.match(shown(manyPorts), /u send its 2 ports here/);
    const has = manyPorts.plainLocalhost?.concat({ port: 3002, name: "shop" });
    assert.match(shown({ ...manyPorts, plainLocalhost: has ?? [] }), /u stop sending its 2 ports/);
    assert.match(shown(everyday), /u send localhost:3000 here/);
  });
});

describe("starting at login, on the screen", () => {
  const shown = (state: State, columns = 100, rows = 24) => lines(state, columns, rows).join("\n");

  it("fits at every size", () => {
    assertFits(after(everyday, "down", "l"), "the question");
    assertFits(after(atLogin), "chosen");
    assertFits(after({ ...atLogin, loginItemOff: true }), "turned off");
    assertFits(after(backAtLogin), "after a restart");
    assertFits(after(manyPorts, "down"), "many ports");
    assertFits(after(withGone), "gone");
    const long = status(
      Array.from({ length: 9 }, (_, i) => project(`${"n".repeat(60)}${i}`, { autostart: true })),
    );
    assertFits(after({ ...long, loginItemOff: true, resume: [] }), "long names");
  });

  it("a name that needs the room goes before the note", () => {
    const name = "a".repeat(30);
    const read = status([project(name, { autostart: true })]);
    assert.match(shown(after(read), 80), /› ● a{12,}/);
    assert.doesNotMatch(shown(after(read), 80), /a {2}at login/);
    assert.match(shown(after(read), 80), /At login {2}starts by itself, and stays on until/);
  });

  it("narrow, it says the same in fewer words", () => {
    assert.match(shown(after(atLogin), 50), /At login {2}starts by itself, and stays on\n/);
    const off = shown(after({ ...atLogin, loginItemOff: true }), 60);
    assert.match(off, /▲ Start at login {2}is turned off in macOS\n/);
    assert.match(off, /At login {2}turned off in macOS’s Login Items\n/);
    const none = shown(after({ ...everyday, loginItemOff: true }));
    assert.doesNotMatch(none, /turned off/, "no project was chosen");
  });
});

describe("setting a port, on the screen", () => {
  const shown = (state: State, columns = 100) => lines(state, columns).join("\n");

  it("fits at every size", () => {
    assertFits(after(wrongPort, "down", "enter"), "the question");
    assertFits(after(wrongWith({ isSet: true, choose: null }), "down"), "set by now");
    assertFits(after(inFile, "down"), "a file");
  });

  it("offers enter only for the port that is sure", () => {
    assert.match(
      shown(after(wrongPort, "down")),
      /Press enter to set it to 5100\.[\s\S]*enter set port 5100/,
    );
    const guess = shown(after(wrongWith({ found: [5100, 5101], isGuess: true }), "down"));
    assert.doesNotMatch(guess, /enter/);
    assert.match(guess, /Put this in portmates\.json/);
    assert.match(shown(after(inFile, "down")), /Its portmates\.json says so/);
  });

  it("in a terminal it is only set, and the question says what is left to do", () => {
    const asked = shown(after(wrongWith({}, false), "down", "enter"));
    assert.match(
      asked,
      /It runs in a terminal, so stop it there and start it again\. Then it is at/,
    );
    assert.match(asked, /y set it {3}esc/);
  });

  it("for a worktree that follows its main checkout, the question names that", () => {
    const choose = { name: "cookbook", port: 5100, isMain: true };
    const asked = shown(after(wrongWith({ choose }), "down", "enter"));
    assert.match(asked, /Set cookbook to port 5100\?/);
    assert.match(asked, /That is the main checkout of recipe-book, which follows its port\./);
  });

  it("set by now, it only has to start again", () => {
    const set = { isSet: true, choose: null } as const;
    const here = shown(after(wrongWith(set), "down"));
    assert.match(here, /Port 5100 is set by now, .* Press enter to start\s+it again\./);
    assert.match(here, /enter start again/);
    assert.match(shown(after(wrongWith(set), "down", "enter")), /Start recipe-book again on port/);
    const terminal = shown(after(wrongWith(set, false), "down"));
    assert.match(terminal, /Stop it in its terminal and start it\s+there again\./);
    assert.doesNotMatch(terminal, /enter/);
  });
});

it("the note that a project starts at login is faint", () => {
  const drawn = draw(after(atLogin), { columns: 100, rows: 24, homeDir: HOME, now: NOW });
  const note = drawn.flatMap(({ spans }) => spans).find(({ text }) => text === "  at login");
  assert.deepEqual(note, { text: "  at login", faint: true });
});
