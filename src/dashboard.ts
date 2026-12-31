import { StringDecoder } from "node:string_decoder";
import type { ReadStream, WriteStream } from "node:tty";
import { errorText } from "./commands/context.ts";
import {
  type CleanUpAction,
  type CleanUpQuestion,
  type Preview,
  withPreview,
} from "./dashboard/clean-up.ts";
import type { InstallAnswer, InstallOffer } from "./dashboard/install.ts";
import { askInstall } from "./dashboard/install.ts";
import { type Input, type Key, KeyReader, type Rgb } from "./dashboard/keys.ts";
import { plain, withText } from "./dashboard/output.ts";
import type { SavedChoice } from "./dashboard/setup.ts";
import {
  type Action,
  actionIds,
  canHalfFail,
  type DashboardStatus,
  goingOn,
  initialState,
  isCleanUp,
  type PortAction,
  pressAll,
  type State,
  withReadBegun,
  withResult,
  withSetup,
  withStatus,
} from "./dashboard/state.ts";
import { takeTerminal } from "./dashboard/terminal.ts";
import { draw, isTooSmall, outputPage, paint, showsArt, tintCode } from "./dashboard/view.ts";
import type { Script } from "./status.ts";
import { type Checkout, PortmatesError, type Program, type StartCommand } from "./types.ts";

/** An action failed because something has to be run first. The dashboard makes that stand out. */
export class CommandFirst extends PortmatesError {
  /** Why, without the project's name, up to the words before the command. */
  readonly reason: string;
  readonly command: string;
  constructor(name: string, reason: string, command: string) {
    super(`${name}: ${reason} ${command}`);
    this.reason = reason;
    this.command = command;
  }
}

/** The same about packages, which Portmates can install itself when the person says so. */
export class InstallFirst extends CommandFirst {
  readonly install: InstallOffer;
  constructor(name: string, reason: string, command: string, install: InstallOffer) {
    super(name, reason, command);
    this.install = install;
  }
}

export interface DashboardOptions {
  input: ReadStream;
  output: WriteStream;
  /** Shown as ~. */
  homeDir: string;
  color: boolean;
  readStatus(): Promise<DashboardStatus>;
  openWindow(checkout: Checkout): Promise<void>;
  stopProject(checkout: Checkout): Promise<void>;
  /** In the background, so it goes on after the dashboard is closed. */
  startProject(checkout: Checkout, start: StartCommand, install?: InstallAnswer): Promise<void>;
  /** Stops it and starts it again as it runs now, in its terminal when it has one. */
  restartProject(checkout: Checkout): Promise<void>;
  /** The last part of what its background run printed, escape codes and all. */
  readOutput(checkout: Checkout): Promise<string>;
  /** Also brings the proxy back, now that the port is free. */
  stopProgram(program: Program, port: number): Promise<void>;
  /**
   * Stops a program that Portmates didn't start, and then starts its project in the
   * background. Starts nothing when it couldn't be stopped.
   */
  moveProject(
    program: Program,
    port: number,
    checkout: Checkout,
    start: StartCommand,
  ): Promise<void>;
  /** Whether it is left running when nobody uses it. */
  setKeepOn(checkout: Checkout, keepOn: boolean): Promise<void>;
  /** Whether it starts when the person logs in. Resolves with what may still keep it from that. */
  setAutostart(checkout: Checkout, autostart: boolean): Promise<string[]>;
  /** Sets the port, and starts the project again when it runs in the background. */
  setPort(change: PortAction): Promise<void>;
  /** Where plain localhost goes on these ports. Null: to the list of projects. */
  setDefault(name: string | null, ports: number[]): Promise<void>;
  /** Removes the record and the browser profile. The question was already asked. */
  forget(checkout: Checkout): Promise<void>;
  /** The scripts of its package.json. */
  readScripts(checkout: Checkout): Promise<Script[]>;
  /** What installs the packages of its worktrees, or null when nothing says it. */
  readInstall(checkout: Checkout): Promise<string[] | null>;
  /**
   * Fails when the scripts aren't the ones of the choice any more. Resolves with what may still
   * keep something of it from working.
   */
  saveSetup(checkout: Checkout, choice: SavedChoice): Promise<string[]>;
  // These are about several projects, side by side. One that fails doesn't keep the others
  // from going on, and the message in the end names it.
  /** Starts each as it ran last. */
  resume(checkouts: Checkout[]): Promise<void>;
  /** So that they can be resumed together. */
  stopAll(checkouts: Checkout[]): Promise<void>;
  /** Forgets each that still is what it was: `finished`, or else its folder is gone. */
  clear(checkouts: Checkout[], finished: Checkout[]): Promise<void>;
  /** What cleaning up this project would do now. */
  previewCleanUp(question: CleanUpQuestion, signal: AbortSignal): Promise<Preview>;
  /** Does what was decided about clean-up. Resolves with how it went. */
  cleanUp(action: CleanUpAction): Promise<string[]>;
  /** Where the reason goes when an action fails after quitting. process.stderr by default. */
  errors?: { write(text: string): unknown };
  /**
   * Ends the process, for when a signal or ctrl-c says not to wait for what is
   * still going: that would keep it alive. process.exit by default.
   */
  exit?(code: number): void;
}

/** From the end of one read to the start of the next. */
const READ_EVERY = 2000;
/** The same for the output that is open. */
const READ_OUTPUT_EVERY = 1000;
/** The terminal has this long to say its colours. */
const COLORS_WITHIN = 100;
/** After an esc: the rest of an arrow key arrives sooner than this. */
const ESCAPE_WITHIN = 50;
/** An action that takes longer than this after quitting is named. */
const QUIET_FOR = 300;

/**
 * Shows the dashboard until the person quits it, and finishes what they confirmed
 * before that. Resolves with the exit code.
 */
export function runDashboard(options: DashboardOptions): Promise<number> {
  return new Promise((resolve, reject) => run(options, resolve, reject));
}

function run(
  options: DashboardOptions,
  resolve: (code: number) => void,
  reject: (error: unknown) => void,
): void {
  const { input, output, color, homeDir } = options;
  const { errors = process.stderr, exit = (code: number) => process.exit(code) } = options;
  let state = initialState;
  /** open: on the screen. finishing: the terminal is back, but actions are still going. */
  let phase: "open" | "finishing" | "over" = "open";

  const close = () => {
    clearTimeout(readTimer);
    clearTimeout(outputTimer);
    clearTimeout(escapeTimer);
    clearTimeout(colorTimer);
    looking?.stop.abort();
    input.off("data", onData);
    output.off("resize", onResize);
    terminal.restore();
  };
  const finish = (settle: () => void) => {
    if (phase === "over") return;
    phase = "over";
    close();
    clearTimeout(noticeTimer);
    terminal.release();
    settle();
  };
  /** Quit was pressed. What was confirmed before that is still carried out. */
  const finishActions = () => {
    phase = "finishing";
    close();
    if (going.size === 0) return finish(() => resolve(0));
    noticeTimer = setTimeout(() => output.write(`${goingOn([...going])}\n`), QUIET_FOR);
  };
  /** A signal, or the terminal went away. */
  const interrupted = (code: number) =>
    finish(() => {
      resolve(code);
      // After whoever waits for the code got it.
      if (going.size > 0 || reading || readingOutput) setImmediate(() => exit(code));
    });
  /** Nothing outside calls these, so an error in them would leave the terminal as it is. */
  const guarded =
    <Args extends unknown[]>(handle: (...args: Args) => void) =>
    (...args: Args) => {
      if (phase !== "open") return;
      try {
        handle(...args);
      } catch (error) {
        finish(() => reject(error));
      }
    };

  // The screen

  let tint: string | null = null;
  const show = () => {
    const { columns, rows } = terminal;
    const screen = { columns, rows, homeDir, now: Date.now() };
    if (state.opening && !showsArt(state, screen)) state = { ...state, opening: false };
    const lines = draw(state, screen);
    terminal.show(lines.map((line) => paint(line, columns, color, tint)));
  };
  const update = (next: State) => {
    state = next;
    show();
    previewCleanUp();
  };

  // What a clean-up would do, looked up only while the question about that is open

  let looking: { asked: CleanUpQuestion; stop: AbortController } | null = null;

  const previewCleanUp = () => {
    const { question } = state;
    const asked = question?.kind === "cleanUp" && question.preview === undefined ? question : null;
    if (asked === (looking?.asked ?? null)) return;
    looking?.stop.abort();
    looking = null;
    if (!asked) return;
    const stop = new AbortController();
    looking = { asked, stop };
    attempt(() => options.previewCleanUp(asked, stop.signal)).then(
      guarded((preview) => update(withPreview(state, asked, preview))),
      guarded((error) => update(withPreview(state, asked, errorText(error)))),
    );
  };

  // The status

  let readTimer: NodeJS.Timeout | undefined;
  let reading = false;
  let readAgain = false;
  /** Actions that finished since the last read began. */
  let settled: string[] = [];

  const read = () => {
    clearTimeout(readTimer);
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    readAgain = false;
    const before = settled;
    settled = [];
    state = withReadBegun(state);
    const next = () => {
      if (readAgain) read();
      else readTimer = setTimeout(guarded(read), READ_EVERY);
    };
    const result = attempt(options.readStatus).finally(() => {
      reading = false;
    });
    result.then(
      guarded((status) => {
        update(withStatus(state, status, before));
        next();
      }),
      guarded((error) => {
        settled = [...before, ...settled];
        update({ ...state, problem: `Reading what runs failed: ${errorText(error)}` });
        next();
      }),
    );
  };

  // The output, read only while it is open

  let outputTimer: NodeJS.Timeout | undefined;
  let readingOutput = false;

  const readOutput = () => {
    clearTimeout(outputTimer);
    const opened = state.output;
    if (!opened || readingOutput) return;
    readingOutput = true;
    const { checkout } = opened;
    const ended = (text: string | null, problem: string | null) => {
      readingOutput = false;
      guarded(() => {
        const { output } = state;
        // Closed by now, and maybe another one opened.
        if (output?.checkout.name !== checkout.name) return readOutput();
        const next = text === null ? { ...output, problem } : withText(output, text);
        update({ ...state, output: next });
        outputTimer = setTimeout(guarded(readOutput), READ_OUTPUT_EVERY);
      })();
    };
    attempt(async () => options.readOutput(checkout)).then(
      (text) => ended(text, null),
      (error) => ended(null, `Reading the output failed: ${errorText(error)}`),
    );
  };

  // The scripts, read once when the setup is opened

  const readScripts = () => {
    const opened = state.setup;
    if (!opened || opened.choice) return;
    const ended = guarded((next: () => State) => {
      // Closed by now, and maybe another one opened.
      if (state.setup === opened) update(next());
    });
    const { checkout } = opened;
    attempt(() => Promise.all([options.readScripts(checkout), options.readInstall(checkout)])).then(
      ([scripts, install]) => ended(() => withSetup(state, scripts, install)),
      (error) => {
        const text = `Reading package.json failed: ${errorText(error)}`;
        ended(() => ({ ...state, setup: null, message: { text, error: true } }));
      },
    );
  };

  // The actions

  const perform = (action: Exclude<Action, Saying | CleanUpAction>): Promise<void> => {
    switch (action.kind) {
      case "open":
        return options.openWindow(action.checkout);
      case "start":
        if (!action.answer) return options.startProject(action.checkout, action.start);
        return options.startProject(action.checkout, action.start, action.answer);
      case "restart":
        return options.restartProject(action.checkout);
      case "stopProject":
        return options.stopProject(action.checkout);
      case "stopProgram":
        return options.stopProgram(action.row.program, action.row.ports[0] as number);
      case "move": {
        const { row, checkout, start } = action;
        return options.moveProject(row.program, row.ports[0] as number, checkout, start);
      }
      case "setKeepOn":
        return options.setKeepOn(action.checkout, action.keepOn);
      case "setPort":
        return options.setPort(action);
      case "setDefault":
        return options.setDefault(action.name, action.ports);
      case "forget":
        return options.forget(action.checkout);
      case "resume":
        return options.resume(action.checkouts);
      case "stopAll":
        return options.stopAll(action.checkouts);
      case "clear":
        return options.clear(action.checkouts, action.finished);
      case "quit":
        return Promise.resolve();
    }
  };
  /** Resolves with what there is to say about it although it was done. */
  const performAny = async (action: Action): Promise<string[]> => {
    if (action.kind === "setAutostart") {
      return options.setAutostart(action.checkout, action.autostart);
    }
    if (action.kind === "saveSetup") return options.saveSetup(action.checkout, action.choice);
    if (isCleanUp(action)) return options.cleanUp(action);
    await perform(action);
    return [];
  };
  const going = new Set<Action>();
  let noticeTimer: NodeJS.Timeout | undefined;
  let failed = false;

  const showResult = guarded(
    (action: Action, error: string | null, cause: unknown, problems: string[]) => {
      if (error === null || canHalfFail(action)) settled.push(...actionIds(action));
      const first = cause instanceof CommandFirst ? cause : null;
      const asking = first instanceof InstallFirst && askInstall(state, action, first.install);
      update(asking || withResult(state, action, first?.reason ?? error, first?.command, problems));
      read();
    },
  );
  const start = (action: Action) => {
    going.add(action);
    const ended = (error: string | null, cause: unknown, problems: string[]) => {
      going.delete(action);
      if (phase === "open") showResult(action, error, cause, problems);
      if (phase !== "finishing") return;
      for (const problem of problems) errors.write(`${plain(problem)}\n`);
      if (error !== null) {
        failed = true;
        errors.write(`${plain(error)}\n`);
      }
      if (going.size === 0) finish(() => resolve(failed ? 1 : 0));
    };
    performAny(action).then(
      (problems) => ended(null, undefined, problems),
      (error) =>
        ended(errorText(error) || "That didn’t work, and there is no reason given.", error, []),
    );
  };

  // The keys

  const keys = new KeyReader();
  const decoder = new StringDecoder("utf8");
  let escapeTimer: NodeJS.Timeout | undefined;

  const handle = (inputs: Input[]) => {
    const pressed: Key[] = [];
    for (const each of inputs) {
      if (each.kind === "color") colorArrived(each.which, each.rgb);
      else pressed.push(each);
    }
    if (pressed.length === 0 || leaving) return;
    if (isTooSmall(terminal)) {
      // Nothing of the list or a question is visible, so only leaving is possible.
      const leaves = (each: Key) =>
        each.kind === "interrupt" || (each.kind === "text" && each.text === "q");
      if (pressed.some(leaves)) quit();
      return;
    }
    const { setup } = state;
    const { state: next, actions } = pressAll(state, pressed, outputPage(terminal));
    update(next);
    if (next.setup !== setup) readScripts(); // Opened just now, unless it was read already.
    if (next.output?.text === null) readOutput(); // Opened just now.
    for (const action of actions) {
      if (action.kind === "quit") return quit();
      start(action);
    }
  };
  const onData = guarded((data: Buffer | string) => {
    clearTimeout(escapeTimer);
    handle(keys.read(typeof data === "string" ? data : decoder.write(data)));
    if (phase !== "open" || !keys.undecided) return;
    escapeTimer = setTimeout(() => {
      // On a busy machine the rest may be here already, only not read yet.
      setImmediate(
        guarded(() => {
          if (keys.undecided) handle(keys.decide());
        }),
      );
    }, ESCAPE_WITHIN);
  });
  const onResize = guarded(() => {
    terminal.forget();
    show();
  });

  // The colours

  const colors: { text?: Rgb; background?: Rgb } = {};
  let awaitingColors = color;
  /** Quit was pressed, and only the colours are still waited for. */
  let leaving = false;
  const colorArrived = (which: "text" | "background", rgb: Rgb) => {
    if (!awaitingColors) return;
    colors[which] = rgb;
    if (!colors.text || !colors.background) return;
    const exact = /^(truecolor|24bit)$/.test(process.env.COLORTERM ?? "");
    tint = tintCode(colors.text, colors.background, exact);
    show();
    stopAwaiting();
  };
  const stopAwaiting = () => {
    clearTimeout(colorTimer);
    awaitingColors = false;
    if (leaving) finishActions();
  };
  const quit = () => {
    // The shell would take an answer that is still on its way for typed text.
    leaving = awaitingColors;
    if (!leaving) finishActions();
  };

  const terminal = takeTerminal(input, output, color, interrupted);
  // An answer that is here by then, but not read yet, still counts.
  const colorTimer = color
    ? setTimeout(() => setImmediate(guarded(stopAwaiting)), COLORS_WITHIN)
    : undefined;
  guarded(() => {
    input.on("data", onData);
    output.on("resize", onResize);
    input.resume();
    show();
    read();
  })();
}

/** These can have something to say although they were done. */
type Saying = Extract<Action, { kind: "setAutostart" | "saveSetup" }>;

/** Calls it, and has it reject when it throws instead. */
const attempt = async <T>(call: () => Promise<T>): Promise<T> => call();
