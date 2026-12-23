import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Output,
  openOutput,
  readable,
  scroll,
  visible,
  withText,
} from "../../src/dashboard/output.ts";
import { shop } from "./helpers.ts";

const page = { columns: 20, rows: 4 };
const opened = (text: string): Output => withText(openOutput(shop.checkout), text);
const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from }, (_, i) => `line ${from + i}\n`).join("");

describe("what a project printed", () => {
  it("loses its colours, titles, links and cursor movements", () => {
    const cases: [string, string][] = [
      ["\x1b[1;32mgreen\x1b[0m \x1b[38;2;1;2;3mtoo\x1b[m", "green too"],
      ["\x1b]0;title\x07a\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\", "alink"],
      ["\x1b[?25l\x1b[2J\x1b[Ha\x1b(B\x1b=b\x1bc", "ab"],
      ["\x9b31mred\x9dtitle\x9c.", "red."],
      ["\x1bPdata\x1b\\\x1b_more\x1b\\end", "end"],
      ["a\x00b\x07c\x7f", "abc"],
      ["a\tb", "a       b"],
      ["a\u202eb\u2028c", "a?b?c"],
    ];
    for (const [text, expected] of cases) {
      assert.deepEqual(readable(text), [expected], JSON.stringify(text));
    }
  });

  it("shows how a line was in the end", () => {
    const cases: [string, string][] = [
      ["10%\r50%\r100%\r\n", "100%"],
      ["loading\rdone", "doneing"],
      ["loading\r\x1b[Kdone", "done"],
      ["loading\x1b[2K\x1b[1Gdone", "done"],
      ["loading\x1b[2K\rdone", "done"],
      ["abc\b\bX", "aXc"],
      ["日本\rx", "x本"],
    ];
    for (const [text, expected] of cases) {
      assert.deepEqual(readable(text), [expected], JSON.stringify(text));
    }
  });

  it("no way to cut a sequence leaves anything that controls the terminal", () => {
    const text = "a\x1b[38;5;1mb\x1b]0;title\x07c\x1b]8;;x\x1b\\d\x1bPq\x1b\\e\x1b(B\r\n日\x1b[0m";
    for (let i = 0; i <= text.length; i += 1) {
      for (const part of [text.slice(i), text.slice(0, i)]) {
        assert.doesNotMatch(readable(part).join(""), /[\p{Cc}\p{Cf}\p{Cs}]/u, JSON.stringify(part));
      }
    }
    assert.deepEqual(readable("\ufffd\ufffd rest\nnext"), ["next"], "half a character");
  });

  it("empty lines stay, and the end of the last line is no line", () => {
    assert.deepEqual(readable("a\n\nb\n"), ["a", "", "b"]);
    assert.deepEqual(readable(""), []);
    assert.deepEqual(readable("\n"), [""]);
  });

  it("a great amount of anything stays small, and takes no noticeable time", () => {
    const size = 1024 * 1024;
    const pieces = [
      "\x1b",
      "\x1b[",
      "\x1b]",
      "\x1b[1;",
      "x\r",
      "\t\r",
      "\u0301",
      "日",
      "\n",
      "\x1b[K",
      "x\b",
    ];
    const began = process.cpuUsage();
    for (const piece of pieces) {
      const output = opened(piece.repeat(size / piece.length));
      assert.ok(output.lines.length <= 5000);
      assert.ok(output.lines.join("").length <= 256 * 1024, JSON.stringify(piece));
      assert.equal(visible(scroll(output, -1, page), page).length <= page.rows, true);
    }
    // Far more than it needs, and far less than something that grows with the square.
    const { user } = process.cpuUsage(began);
    assert.ok(user < 10_000_000, `${user / 1000} ms`);
  });
});

describe("scrolling", () => {
  it("follows the end until someone scrolls up, and again at the end", () => {
    const first = opened(numbered(0, 10));
    assert.deepEqual(visible(first, page), ["line 6", "line 7", "line 8", "line 9"]);
    const more = withText(first, numbered(0, 11));
    assert.equal(visible(more, page).at(-1), "line 10");

    const up = scroll(more, -2, page);
    assert.equal(visible(up, page)[0], "line 5");
    const later = withText(up, numbered(0, 20));
    assert.equal(visible(later, page)[0], "line 5", "it stays there");
    const end = scroll(later, 100, page);
    assert.equal(end.top, null);
    assert.equal(visible(withText(end, numbered(0, 30)), page).at(-1), "line 29");
  });

  it("stops at both ends", () => {
    const output = opened(numbered(0, 10));
    assert.equal(visible(scroll(output, -100, page), page)[0], "line 0");
    assert.equal(scroll(output, 1, page), output);
    const short = opened("one\n");
    assert.equal(scroll(short, -1, page), short);
    assert.deepEqual(visible(short, page), ["one"]);
  });

  it("keeps its place when the oldest lines go", () => {
    const up = scroll(opened(numbered(0, 50)), -20, page);
    const [top] = visible(up, page);
    assert.equal(visible(withText(up, numbered(10, 60)), page)[0], top);
    assert.equal(visible(withText(up, numbered(55, 90)), page)[0], "line 55", "gone too");
  });

  it("wraps long lines, and keeps the place when the width changes", () => {
    const output = opened(`${"a".repeat(30)}\n${"日".repeat(15)}\nend\n`);
    assert.deepEqual(visible(output, page), [
      "a".repeat(10),
      "日".repeat(10),
      "日".repeat(5),
      "end",
    ]);
    const up = scroll(output, -1, page);
    assert.equal(visible(up, page)[0], "a".repeat(20));
    assert.equal(visible(up, { columns: 10, rows: 4 })[0], "a".repeat(10));
    assert.equal(visible(up, { columns: 100, rows: 1 })[0], "a".repeat(30));
  });

  it("a read that gives the same changes nothing", () => {
    const output = opened("a\n");
    assert.equal(withText(output, "a\n"), output);
    assert.equal(withText({ ...output, problem: "No." }, "a\n").problem, null);
  });
});
