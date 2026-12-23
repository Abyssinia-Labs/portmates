/**
 * What a terminal shows after a program wrote to it: the characters and their
 * styles. Grown from test/runner/screen.ts for programs that draw the whole
 * screen. Throws on anything it doesn't know.
 */
export class Screen {
  columns: number;
  rows: number;
  /** Private modes that were switched: 1049 the alternate screen, 25 the cursor, … */
  modes = new Map<string, boolean>();
  #cells: { char: string; style: string }[][] = [];
  #row = 0;
  #column = 0;
  #style = "";

  constructor(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.#cells = this.#cells.slice(0, rows).map((line) => line.slice(0, columns));
  }

  write(output: string): void {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what terminals read.
    const tokens = /\x1b\[([?\d;]*)([A-Za-z])|\x1b\]1[01];\?\x07|[\s\S]/gu;
    for (const [token, parameters = "", command] of output.matchAll(tokens)) {
      if (token.startsWith("\x1b]")) continue;
      if (command) this.#control(command, parameters);
      else if (token === "\n" && this.modes.get("1049") === false) {
        // Only for what is said after the dashboard gave the terminal back.
        this.#row += 1;
        this.#column = 0;
      } else if (token < " ") throw new Error(`Unknown output: ${JSON.stringify(token)}`);
      else this.#put(token);
    }
  }

  #control(command: string, parameters: string): void {
    const [first, second] = parameters.split(";").map((part) => Number(part) || 1);
    if (parameters.startsWith("?")) {
      this.modes.set(parameters.slice(1), command === "h");
      // Another screen, which is taken to be empty.
      if (parameters === "?1049") [this.#cells, this.#row, this.#column] = [[], 0, 0];
    } else if (command === "H") [this.#row, this.#column] = [(first ?? 1) - 1, (second ?? 1) - 1];
    else if (command === "J" && parameters === "2") this.#cells = [];
    else if (command === "K") {
      const line = this.#cells[this.#row];
      if (line) line.length = Math.min(line.length, this.#column);
    } else if (command === "m") {
      this.#style = parameters === "0" ? "" : `${this.#style};${parameters}`.replace(/^;/, "");
    } else throw new Error(`Unknown output: esc [${parameters}${command}`);
  }

  #put(char: string): void {
    if (this.#row >= this.rows) throw new Error(`Wrote ${JSON.stringify(char)} below the screen`);
    if (this.#column >= this.columns) throw new Error(`Line ${this.#row + 1} is too wide`);
    while (this.#cells.length <= this.#row) this.#cells.push([]);
    const line = this.#cells[this.#row] as { char: string; style: string }[];
    while (line.length < this.#column) line.push({ char: " ", style: "" });
    line[this.#column] = { char, style: this.#style };
    this.#column += 1;
  }

  lines(): string[] {
    return Array.from({ length: this.rows }, (_, i) =>
      (this.#cells[i] ?? [])
        .map((cell) => cell.char)
        .join("")
        .trimEnd(),
    );
  }

  text(): string {
    return this.lines().join("\n");
  }

  /** The style of the first place where this text stands, as the numbers of esc [ … m. */
  styleOf(text: string): string {
    for (const [i, line] of this.lines().entries()) {
      const at = line.indexOf(text);
      if (at >= 0) return this.#cells[i]?.[at]?.style ?? "";
    }
    throw new Error(`"${text}" isn't on the screen:\n${this.text()}`);
  }

  /** How far to the right the line with this text is coloured or written. */
  extentOf(text: string): number {
    const at = this.lines().findIndex((line) => line.includes(text));
    return this.#cells[at]?.length ?? 0;
  }
}
