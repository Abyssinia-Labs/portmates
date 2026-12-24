import type { Line, Span } from "./view.ts";

/** Plain ASCII, so that it looks the same in every font. */
const NAME = [
  " ___         _              _",
  "| _ \\___ _ _| |_ _ __  __ _| |_ ___ ___",
  "|  _/ _ \\ '_|  _| '  \\/ _` |  _/ -_|_-<",
  "|_| \\___/_|  \\__|_|_|_\\__,_|\\__\\___/__/",
];
const BOAT = ["  |\\  ", "  |_\\ ", "\\____/"];
const WATER = "~~";

/** Where the harbour begins. */
const HARBOUR = 45;
const BERTH = WATER.length + 6;
/** Below this there is no harbour beside the name. */
export const ART_COLUMNS = HARBOUR + 2 * BERTH;

/**
 * What the dashboard opens with, in place of its title: the name, and one port in which each
 * running project has its boat, as many as fit.
 */
export function artLines(running: number, right: string, columns: number): Line[] {
  const width = columns - HARBOUR;
  const boats = Math.min(running, Math.floor(width / BERTH));
  const water = (length: number): Span => ({
    text: "~".repeat(length),
    faint: true,
    color: "cyan",
  });
  const berths = (part: string, before: Span): Span[] =>
    Array.from({ length: boats }, () => [before, { text: part }]).flat();
  const air: Span = { text: " ".repeat(WATER.length) };
  const [mast = "", sail = "", hull = ""] = BOAT;
  const beside: Span[][] = [
    [{ text: right.padStart(width), faint: true }],
    berths(mast, air),
    berths(sail, air),
    [...berths(hull, water(WATER.length)), water(width - boats * BERTH)],
  ];
  return NAME.map((text, i) => ({
    spans: [{ text: `  ${text}`.padEnd(HARBOUR), bold: true }, ...(beside[i] ?? [])],
  }));
}
