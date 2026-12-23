import type { ReadStream, WriteStream } from "node:tty";

const ENTER =
  "\x1b[?1049h" + // the alternate screen
  "\x1b[?25l" + // no cursor
  "\x1b[?7l" + // a line that turns out too wide is cut off instead of wrapping
  "\x1b[?2004h" + // marks pasted text
  "\x1b[H\x1b[2J";
const LEAVE = "\x1b[0m\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[?1049l";
const ASK_COLORS = "\x1b]10;?\x07\x1b]11;?\x07";
// Terminals that know it show everything in between at once; others ignore it.
const DRAW = "\x1b[?2026h";
const DRAWN = "\x1b[?2026l";

const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export interface Terminal {
  readonly columns: number;
  readonly rows: number;
  /** Puts these lines on the screen, one per row. Writes only the ones that changed. */
  show(lines: string[]): void;
  /** Has the next `show` write everything, after a resize. */
  forget(): void;
  /** Puts the terminal back as it was. Doing it again changes nothing. */
  restore(): void;
  /** Also stops listening for signals. Until then they still go to `ended`. */
  release(): void;
}

/**
 * Takes the terminal over, and gives it back whatever happens: also when the
 * process exits or crashes without calling `restore`. `ended` is called with an
 * exit code when a signal arrives or the terminal goes away.
 */
export function takeTerminal(
  input: ReadStream,
  output: WriteStream,
  askColors: boolean,
  ended: (code: number) => void,
): Terminal {
  const wasRaw = input.isRaw === true;
  let shown: string[] = [];
  let restored = false;

  const restore = () => {
    if (restored) return;
    restored = true;
    try {
      output.write(LEAVE);
    } finally {
      input.setRawMode(wasRaw);
      input.pause();
      process.off("exit", restore);
      process.off("uncaughtExceptionMonitor", restore);
    }
  };
  const release = () => {
    restore();
    input.off("end", gone);
    input.off("close", gone);
    for (const [signal, handler] of handlers) process.off(signal, handler);
    // `gone` stays for errors: one that arrives late has nobody else to go to.
  };
  const gone = () => ended(SIGNALS.SIGHUP);
  const handlers = Object.entries(SIGNALS).map(
    ([signal, code]) => [signal, () => ended(code)] as const,
  );

  process.on("exit", restore);
  // Before Node writes the error, so that it isn't written to the alternate screen.
  process.on("uncaughtExceptionMonitor", restore);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  input.on("end", gone);
  input.on("close", gone);
  input.on("error", gone);
  output.on("error", gone);

  input.setRawMode(true);
  output.write(ENTER + (askColors ? ASK_COLORS : ""));

  return {
    get columns() {
      return output.columns || 80;
    },
    get rows() {
      return output.rows || 24;
    },
    show(lines) {
      if (restored) return;
      const changed = lines.flatMap((line, i) =>
        line === shown[i] ? [] : [`\x1b[${i + 1};1H${line}`],
      );
      shown = lines;
      if (changed.length > 0) output.write(DRAW + changed.join("") + DRAWN);
    },
    forget() {
      shown = [];
    },
    restore,
    release,
  };
}
