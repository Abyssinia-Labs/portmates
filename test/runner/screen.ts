/**
 * What a person sees after a program wrote `output` to a terminal: the lines
 * that scrolled off the top, then the screen. Knows what bun and our tests use,
 * and throws on anything else rather than showing a screen that isn't true.
 */
export function render(output: string, { rows = 24, columns = 80 } = {}): string[] {
  const lines: string[][] = [[]];
  let top = 0;
  let row = 0;
  let column = 0;
  const line = (): string[] => {
    while (lines.length <= row) lines.push([]);
    return lines[row] as string[];
  };
  const down = () => {
    row += 1;
    line();
    top = Math.max(top, row - rows + 1);
  };

  // A control sequence, a title, or one character.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what terminals read.
  const tokens = /\x1b\[([?\d;]*)([A-Za-z])|\x1b\][^\x07]*\x07|[\s\S]/gu;
  for (const [token, parameters = "", command] of output.matchAll(tokens)) {
    const count = Number(parameters) || 1;
    if (command === "m" || token.startsWith("\x1b]")) continue;
    if (/^\?(25|2004|2026)$/.test(parameters)) continue;
    if (command === "A") row = Math.max(top, row - count);
    else if (command === "G") column = count - 1;
    else if (command === "K" && Number(parameters) === 0)
      line().length = Math.min(line().length, column);
    else if (command === "J" && Number(parameters) === 0) {
      line().length = Math.min(line().length, column);
      lines.length = row + 1;
    } else if (token === "\r") column = 0;
    else if (token === "\n") down();
    else if (token === "\b") column = Math.max(0, column - 1);
    else if (token < " ") throw new Error(`Unknown terminal output: ${JSON.stringify(token)}`);
    else {
      if (column === columns) {
        column = 0;
        down();
      }
      while (line().length < column) line().push(" ");
      line()[column] = token;
      column += 1;
    }
  }
  return lines.map((characters) => characters.join("").trimEnd());
}
