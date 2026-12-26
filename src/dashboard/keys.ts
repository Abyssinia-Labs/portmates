export type Rgb = [number, number, number];

export type Key =
  | {
      kind:
        | "up"
        | "down"
        | "left"
        | "right"
        | "pageUp"
        | "pageDown"
        | "enter"
        | "escape"
        | "backspace"
        | "interrupt";
    }
  /** One typed character. */
  | { kind: "text"; text: string }
  /** Never keys, whatever is in it. */
  | { kind: "paste"; text: string };

/** What a terminal sends: keys, and its answer to our question about its colours. */
export type Input = Key | { kind: "color"; which: "text" | "background"; rgb: Rgb };

const ESC = "\x1b";
const BEL = "\x07";
const CTRL_C = "\x03";
const PASTE_END = "\x1b[201~";
const PASTE_LIMIT = 1000;

const COLOR_STARTS = ["10;rgb:", "11;rgb:", "10;rgba:", "11;rgba:"];
const couldBeColor = (body: string): boolean =>
  COLOR_STARTS.some(
    (begin) =>
      begin.startsWith(body) ||
      (body.startsWith(begin) && /^[\da-f/]{0,24}$/i.test(body.slice(begin.length))),
  );

function readColor(body: string): Input | null {
  const found = /^(1[01]);rgba?:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})(\/|$)/i.exec(body);
  if (!found) return null;
  const part = (hex = "") => Math.round((Number.parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);
  const rgb: Rgb = [part(found[2]), part(found[3]), part(found[4])];
  return { kind: "color", which: found[1] === "10" ? "text" : "background", rgb };
}

/**
 * Turns what the terminal sends into keys. It comes in pieces that can end
 * anywhere, or hold several keys. An esc at the end of a piece is either the
 * key or the start of more: when `undecided`, wait a moment, then call `decide`.
 */
export class KeyReader {
  /**
   * ground: between keys. string: a report that ends with BEL or esc \, of which
   * only colours are wanted. stringEnd: at the esc of that ending.
   */
  #mode: "ground" | "escape" | "csi" | "ss3" | "string" | "stringEnd" | "paste" = "ground";
  #body = "";
  /** The report began with esc ], as colours do. A number follows. */
  #numbered = false;
  /** An esc was taken for the key just now. What follows can still show that it wasn't. */
  #wasEscape = false;
  /** The last characters of a paste, to find its end. */
  #tail = "";
  #found: Input[] = [];

  get undecided(): boolean {
    return this.#mode === "escape" || this.#mode === "stringEnd";
  }

  /** Nothing followed the esc, so it was the key. */
  decide(): Input[] {
    if (this.#mode === "escape") this.#found.push({ kind: "escape" });
    // After a whole colour it is half of the ending, and otherwise somebody wants out.
    if (this.#mode === "stringEnd") {
      this.#found.push(readColor(this.#body) ?? { kind: "escape" });
    }
    if (this.undecided) {
      this.#mode = "ground";
      this.#wasEscape = true;
    }
    return this.#take();
  }

  read(text: string): Input[] {
    if (this.#mode === "paste" && text === CTRL_C) {
      // The end of the paste got lost. Without this there would be no way out.
      this.#mode = "ground";
    }
    for (const char of text) this.#next(char);
    return this.#take();
  }

  #take(): Input[] {
    const found = this.#found;
    this.#found = [];
    return found;
  }

  #next(char: string): void {
    const mode = this.#mode;
    if (mode === "ground") this.#ground(char);
    else if (mode === "escape") this.#escape(char);
    else if (mode === "csi") this.#csi(char);
    else if (mode === "string") this.#string(char);
    else if (mode === "paste") this.#paste(char);
    else {
      this.#mode = "ground";
      if (mode === "stringEnd" && char === "\\") this.#endString();
      else if (mode === "stringEnd") this.#escape(char);
      else if (char < " ") this.#ground(char);
      else this.#arrow(char);
    }
  }

  #ground(char: string): void {
    const wasEscape = this.#wasEscape;
    this.#wasEscape = false;
    // None of these does anything as a key, so taking them for the rest is safe.
    if (wasEscape && char === "\\") return;

    if (wasEscape && (char === "[" || char === "]" || char === "O")) this.#escape(char);
    else if (char === ESC) this.#mode = "escape";
    else if (char === "\r") this.#found.push({ kind: "enter" });
    else if (char === CTRL_C) this.#found.push({ kind: "interrupt" });
    else if (char === "\x7f" || char === "\b") this.#found.push({ kind: "backspace" });
    else if (!/\p{Cc}/u.test(char)) this.#found.push({ kind: "text", text: char });
  }

  #escape(char: string): void {
    this.#mode = "ground";
    this.#body = "";
    if (char === "[") this.#mode = "csi";
    else if (char === "O") this.#mode = "ss3";
    else if (char === "]" || char === "P" || char === "_" || char === "^") {
      this.#mode = "string";
      this.#numbered = char === "]";
    } else {
      this.#found.push({ kind: "escape" });
      this.#ground(char);
    }
  }

  #csi(char: string): void {
    if (char < " " || char > "~") {
      this.#mode = "ground";
      this.#ground(char);
    } else if (char < "@") {
      this.#body += char;
    } else {
      this.#mode = "ground";
      if (char === "~" && this.#body === "200") {
        this.#mode = "paste";
        this.#body = "";
        this.#tail = "";
      } else if (char === "~" && /^5(;|$)/.test(this.#body)) this.#found.push({ kind: "pageUp" });
      else if (char === "~" && /^6(;|$)/.test(this.#body)) this.#found.push({ kind: "pageDown" });
      else this.#arrow(char);
    }
  }

  #arrow(char: string): void {
    if (char === "A") this.#found.push({ kind: "up" });
    else if (char === "B") this.#found.push({ kind: "down" });
    else if (char === "C") this.#found.push({ kind: "right" });
    else if (char === "D") this.#found.push({ kind: "left" });
  }

  #string(char: string): void {
    if (char === BEL) this.#endString();
    else if (char === ESC) this.#mode = "stringEnd";
    else if (char === CTRL_C) {
      this.#mode = "ground";
      this.#ground(char);
    } else {
      // A colour that broke off, or no report at all: what comes now was typed.
      const broken =
        this.#body === ""
          ? !/\d/.test(char)
          : /^1[01];/.test(this.#body) && !couldBeColor(this.#body + char);
      if (this.#numbered && broken) {
        this.#mode = "ground";
        this.#ground(char);
      } else if (this.#body.length < 64) this.#body += char;
    }
  }

  #endString(): void {
    this.#mode = "ground";
    const color = readColor(this.#body);
    if (color) this.#found.push(color);
  }

  #paste(char: string): void {
    if (this.#body.length < PASTE_LIMIT + PASTE_END.length) this.#body += char;
    this.#tail = (this.#tail + char).slice(-PASTE_END.length);
    if (this.#tail !== PASTE_END) return;
    this.#mode = "ground";
    const text = this.#body.endsWith(PASTE_END)
      ? this.#body.slice(0, -PASTE_END.length)
      : this.#body.slice(0, PASTE_LIMIT);
    this.#found.push({ kind: "paste", text });
  }
}
