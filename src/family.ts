import type { Known, ProcessInfo } from "./processes.ts";

/**
 * Remembers what a run's commands started, for when one of them ends without ending
 * that. Its children then belong to nobody, and those with a process group of their
 * own look like any other program.
 *
 * So does a daemon that left on purpose, but that happens while the command goes on:
 * what is no longer below a running command, twice in a row, is forgotten. What was
 * below it until the command itself ended was cut off, and stays a member.
 *
 * What a killed command started after the last look was never seen below it. Each run
 * leaves a marker in the environment of its processes, which finds those: see `lost`.
 */
export class Family {
  readonly #run: number;
  readonly #began: number;
  readonly #roots: number[];
  /** What was there while the command ran: the newest list that is old enough, and later ones. */
  readonly #lists: { at: number; seen: Set<string> }[] = [];
  readonly #known = new Map<number, { startedAt: number; root: number; isAway: boolean }>();

  /** `roots`: the commands, which are children of the process `run.pid`. The main one is first. */
  constructor(run: Known, roots: number[]) {
    this.#run = run.pid;
    this.#began = run.startedAt;
    this.#roots = roots;
  }

  /**
   * Takes in a look at every process on this machine. Later looks have to come later.
   * `at` is when it began, as performance.now().
   */
  note(all: ProcessInfo[], at: number): void {
    const live = new Map(all.filter(({ zombie }) => !zombie).map((one) => [one.pid, one]));
    // Without this run in it, the list isn't complete.
    if (!live.has(this.#run)) return;

    const below = new Map<number, number>();
    for (const root of this.#roots) {
      if (live.get(root)?.parent === this.#run) below.set(root, root);
    }
    for (let size = -1; size !== below.size; ) {
      size = below.size;
      for (const { pid, parent } of live.values()) {
        const root = below.get(parent);
        if (root !== undefined && !below.has(pid)) below.set(pid, root);
      }
    }

    if (below.has(this.#roots[0] as number)) {
      this.#lists.push({ at, seen: new Set([...live.values()].map(keyOf)) });
      this.#lists.splice(0, Math.max(0, this.#oldEnough(at)));
    }

    for (const [pid, one] of this.#known) {
      if (below.has(pid)) continue;
      const isGone = live.get(pid)?.startedAt !== one.startedAt;
      const isRootUp = below.has(one.root);
      if (isGone || (isRootUp && one.isAway)) this.#known.delete(pid);
      else one.isAway = isRootUp;
    }
    for (const [pid, root] of below) {
      const { startedAt } = live.get(pid) as ProcessInfo;
      this.#known.set(pid, { startedAt, root, isAway: false });
    }
  }

  /** Something may be leaving. Or its command is just ending, and it is being cut off. */
  get isUnsure(): boolean {
    return [...this.#known.values()].some(({ isAway }) => isAway);
  }

  get members(): Known[] {
    return [...this.#known]
      .filter(([, { isAway }]) => !isAway)
      .map(([pid, { startedAt }]) => ({ pid, startedAt }));
  }

  /**
   * Processes that weren't there yet when the command was last seen running. Those of the
   * last second before `at` count as well: when a script dies, what started it can go on
   * for a moment, and what the script had started looks as if it had left on purpose.
   */
  newcomers(all: ProcessInfo[], at: number): ProcessInfo[] {
    const seen = this.#lists[this.#oldEnough(at)]?.seen;
    return all.filter(
      (one) =>
        one.pid !== this.#run &&
        !one.zombie &&
        // Starts are in whole seconds. This matters only before the first list.
        one.startedAt + 1_000 > this.#began &&
        !seen?.has(keyOf(one)),
    );
  }

  /**
   * What a command that couldn't clean up left behind, unseen: newcomers that carry this
   * run's marker, and what is between them and the top. That can be a shell, whose
   * environment ps doesn't show. When anything up there isn't new, it is the child of
   * a daemon or of another program, and doesn't count.
   */
  lost(newcomers: ProcessInfo[], marked: ProcessInfo[]): Known[] {
    const byPid = new Map(newcomers.map((one) => [one.pid, one]));
    const found = new Map<number, Known>();
    for (const one of marked) {
      const above: ProcessInfo[] = [];
      let at = byPid.get(one.pid);
      for (; at && !above.includes(at); at = byPid.get(at.parent)) above.push(at);
      if (above.at(-1)?.parent !== 1) continue;
      for (const { pid, startedAt } of above) found.set(pid, { pid, startedAt });
    }
    return [...found.values()];
  }

  /** -1 when the command was seen for less than a second. */
  #oldEnough(at: number): number {
    return this.#lists.findLastIndex((list) => list.at <= at - SETTLED_MS);
  }
}

/** How long something has to be away from a running command before it counts as gone on purpose. */
const SETTLED_MS = 1_000;

const keyOf = ({ pid, startedAt }: Known): string => `${pid} ${startedAt}`;
