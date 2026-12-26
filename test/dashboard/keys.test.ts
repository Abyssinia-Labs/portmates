import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Input, KeyReader } from "../../src/dashboard/keys.ts";

/** What comes out, in short. A null means that nothing came for a while. */
function read(...pieces: (string | null)[]): string[] {
  const reader = new KeyReader();
  return pieces.flatMap((piece) => {
    if (piece !== null) return reader.read(piece).map(short);
    return reader.undecided ? reader.decide().map(short) : [];
  });
}

function short(input: Input): string {
  if (input.kind === "text") return input.text;
  if (input.kind === "paste") return `paste(${input.text})`;
  if (input.kind === "color") return `${input.which}(${input.rgb})`;
  return input.kind;
}

const TEXT = "\x1b]10;rgb:e3e3/ecec/f0f0\x1b\\";
const BACKGROUND = "\x1b]11;rgb:1010/2020/2b2b\x07";

/** Every way to cut a text in two. */
const cuts = (text: string): [string, string][] =>
  Array.from({ length: text.length - 1 }, (_, i) => [text.slice(0, i + 1), text.slice(i + 1)]);

describe("keys", () => {
  it("letters, enter, backspace and ctrl-c, also together", () => {
    assert.deepEqual(read("xy"), ["x", "y"]);
    assert.deepEqual(read("\r\x7f\b\x03"), ["enter", "backspace", "backspace", "interrupt"]);
    assert.deepEqual(read("é日👩"), ["é", "日", "👩"]);
    assert.deepEqual(read("\x00\x01\x1a\t\n\u009b"), [], "other control keys");
  });

  it("arrows, in both forms, with modifiers, joined, and cut anywhere", () => {
    assert.deepEqual(read("\x1b[A\x1b[B\x1bOA\x1bOB\x1b[1;2A"), ["up", "down", "up", "down", "up"]);
    for (const pieces of cuts("\x1b[A")) assert.deepEqual(read(...pieces), ["up"]);
    for (const pieces of cuts("\x1bOB")) assert.deepEqual(read(...pieces), ["down"]);
    assert.deepEqual(read("\x1b", "[", "1", ";", "5", "B"), ["down"]);
    assert.deepEqual(read("\x1b[C\x1b[D\x1bOC\x1bOD"), ["right", "left", "right", "left"]);
  });

  it("page up and down, with modifiers, and cut anywhere", () => {
    assert.deepEqual(read("\x1b[5~\x1b[6~\x1b[5;2~"), ["pageUp", "pageDown", "pageUp"]);
    for (const pieces of cuts("\x1b[6~")) assert.deepEqual(read(...pieces), ["pageDown"]);
  });

  it("other sequences are not keys", () => {
    assert.deepEqual(read("\x1b[3~\x1b[H\x1b[15~\x1bOP\x1b[27;5;9~\x1b[?1;2c\x1b[I"), []);
    assert.deepEqual(read("\x1bP>|iTerm2 3.5\x1b\\q"), ["q"]);
  });

  it("a lone esc is known after a moment", () => {
    assert.deepEqual(read("\x1b"), []);
    assert.deepEqual(read("\x1b", null), ["escape"]);
    assert.deepEqual(read("\x1b", null, "x"), ["escape", "x"]);
    assert.deepEqual(read("\x1b\x1b", null), ["escape", "escape"]);
    assert.deepEqual(read("\x1b\x1b[A"), ["escape", "up"]);
    assert.deepEqual(read("\x1bq"), ["escape", "q"]);
  });

  it("an arrow whose rest came too late is no letters", () => {
    assert.deepEqual(read("\x1b", null, "[A"), ["escape", "up"]);
    assert.deepEqual(read("\x1b[", null, "A"), ["up"]);
    assert.deepEqual(read("\x1b", null, "[", null, "200~xy\x1b[201~"), ["escape", "paste(xy)"]);
  });

  it("ctrl-c works in the middle of anything", () => {
    for (const begin of ["\x1b", "\x1b[", "\x1b[20", "\x1bO", "\x1b]11;rgb:10", "\x1b]52;c;"]) {
      assert.equal(read(begin, "\x03").at(-1), "interrupt", JSON.stringify(begin));
    }
    assert.deepEqual(read("\x1b[200~xy", "\x03"), ["interrupt"], "a paste that never ended");
  });
});

describe("pasted text", () => {
  const paste = "\x1b[200~xy\r\x03q\x1b[A\x1b[201~";
  const expected = ["paste(xy\r\x03q\x1b[A)", "q"];

  it("is never keys, however it is cut", () => {
    assert.deepEqual(read(`${paste}q`), expected);
    for (const pieces of cuts(`${paste}q`)) assert.deepEqual(read(...pieces), expected);
  });

  it("a very long one is cut short, and what comes after it are keys again", () => {
    const [pasted, ...rest] = read(`\x1b[200~${"xy".repeat(50_000)}\x1b[201~q`);
    assert.equal(pasted, `paste(${"xy".repeat(500)})`);
    assert.deepEqual(rest, ["q"]);
  });
});

describe("the answer about colours", () => {
  const colors = ["text(227,236,240)", "background(16,32,43)"];

  it("is read in every form", () => {
    assert.deepEqual(read(TEXT + BACKGROUND), colors);
    assert.deepEqual(read("\x1b]11;rgb:00/80/ff\x07"), ["background(0,128,255)"]);
    assert.deepEqual(read("\x1b]11;rgba:0000/8080/ffff/ffff\x1b\\"), ["background(0,128,255)"]);
  });

  it("is never keys, however it is cut and mixed with them", () => {
    const all = `j${TEXT}${BACKGROUND}k`;
    for (const pieces of cuts(all)) assert.deepEqual(read(...pieces), ["j", ...colors, "k"]);
  });

  it("is never letters when it stops for a while anywhere", () => {
    for (const [first, second] of cuts(TEXT + BACKGROUND)) {
      const found = read(first, null, second).filter((name) => name !== "escape");
      assert.ok(
        found.every((name) => /^(text|background)\(/.test(name)),
        `${JSON.stringify(first)} gave ${found}`,
      );
    }
  });

  it("one that breaks off doesn't swallow the keys", () => {
    assert.deepEqual(read("\x1b]11;rgb:1010/20", "q"), ["q"]);
    assert.deepEqual(read("\x1b]11;rgb:1010/20", "\x1b[A"), ["up"]);
    assert.deepEqual(read("\x1b]11;rgb:1010/20", "\x1b", null), ["escape"]);
  });

  it("one that isn't a colour is no answer", () => {
    assert.deepEqual(read("\x1b]11;\x07q"), ["q"]);
    assert.deepEqual(read("\x1b]4;1;rgb:00/00/00\x07q"), ["q"]);
  });
});
