import { readFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ReadStream, WriteStream } from "node:tty";
import type { KeptWorktree } from "../../src/clean-up/kept.ts";
import type { NeedsYou } from "../../src/clean-up/records.ts";
import type { Preview } from "../../src/dashboard/clean-up.ts";
import type { Key } from "../../src/dashboard/keys.ts";
import { type Page, withText } from "../../src/dashboard/output.ts";
import type { SavedChoice } from "../../src/dashboard/setup.ts";
import * as states from "../../src/dashboard/state.ts";
import {
  type DashboardStatus,
  initialState,
  type PortAction,
  type State,
  type Step,
  withSetup,
  withStatus,
} from "../../src/dashboard/state.ts";
import { draw, type Line, outputPage } from "../../src/dashboard/view.ts";
import { type DashboardOptions, runDashboard } from "../../src/dashboard.ts";
import type { Script } from "../../src/status.ts";
import type {
  Checkout,
  ExtraRun,
  LastRun,
  PortHolder,
  Program,
  ProjectState,
  ProjectStatus,
  Setup,
  StartCommand,
  Status,
  Usage,
  WorktreeChoice,
  WrongPort,
} from "../../src/types.ts";
import { Screen } from "./screen.ts";

export const HOME = "/Users/someone";
/** January 15, at 17:00 in the time zone below, so that a time on the screen is the same anywhere. */
export const NOW = 1_800_000_000_000;
process.env.TZ = "Etc/GMT-9";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MB = 1024 ** 2;

interface Settings {
  state?: ProjectState;
  /** How long it has been running. */
  age?: number;
  ports?: [app: string, publicPort: number, privatePort: number][];
  dir?: string;
  pid?: number;
  background?: boolean;
  start?: ProjectStatus["start"];
  lastRun?: Partial<LastRun>;
  hasOutput?: boolean;
  /** The project that it is a worktree of, by name. Its folder is where Claude Code puts those. */
  of?: string;
  branch?: string;
  gone?: true;
  setup?: Setup;
  /** It is a main checkout in git. */
  isMain?: true;
  /** What was chosen for its worktrees. */
  worktreeScript?: string;
  /** What was chosen for it, as for all worktrees of its main checkout. */
  worktreeChoice?: WorktreeChoice;
  /** What runs beside it. */
  beside?: ExtraRun[];
  keepOn?: true;
  /** It starts at login. */
  autostart?: true;
  /** Of a running one. Null: it wasn't measured. */
  usage?: Usage | null;
  wrongPort?: WrongPort;
  /** For how long nobody has used it. */
  unused?: number;
}

export function project(name: string, settings: Settings = {}): ProjectStatus {
  const { state = "ready", age = MINUTE, ports = [["web", 3000, 42000]] } = settings;
  const { background, start, lastRun, hasOutput, of, branch, gone, setup, beside } = settings;
  const { keepOn, autostart, wrongPort, unused, isMain, worktreeScript, worktreeChoice } = settings;
  const { usage = uses(240, 1) } = settings;
  const mainDir = of === undefined ? undefined : `${HOME}/Projects/${of}`;
  const dir = settings.dir ?? folderOf(name, of);
  const isStopped = state === "stopped" || state === "failed";
  const checkout: Checkout = {
    name,
    dir,
    ports: ports.map(([app, publicPort, privatePort]) => ({ app, publicPort, privatePort })),
    run: isStopped ? null : { pid: settings.pid ?? 4100, startedAt: NOW - age },
  };
  if (checkout.run && background !== undefined) checkout.run.background = background;
  if (checkout.run && beside) checkout.run.extras = beside;
  if (mainDir !== undefined) checkout.mainDir = mainDir;
  if (setup) checkout.setup = setup;
  if (worktreeScript !== undefined) checkout.worktreeScript = worktreeScript;
  if (keepOn) checkout.keepOn = keepOn;
  if (autostart) checkout.autostart = autostart;
  // A run is the last one from its start on.
  if (lastRun || checkout.run) {
    checkout.lastRun = {
      command: DEV,
      cwd: dir,
      startedAt: checkout.run?.startedAt ?? NOW - 20 * MINUTE,
      background: true,
      failed: state === "failed",
      ...lastRun,
    };
  }
  return {
    checkout,
    state,
    ...(start && { start }),
    ...(hasOutput && { hasOutput }),
    ...(branch !== undefined && { branch }),
    ...(gone && { gone }),
    ...(usage && !isStopped && { usage }),
    ...(wrongPort && { wrongPort }),
    ...(isMain && { isMain }),
    ...(worktreeChoice && { worktreeChoice }),
    ...(unused !== undefined && { unusedSince: NOW - unused }),
  };
}

/** `memory` in MB, `cpu` in percent of one core. */
export const uses = (memory: number, cpu: number | null): Usage => ({ memory: memory * MB, cpu });

const folderOf = (name: string, of?: string): string =>
  of === undefined
    ? `${HOME}/Projects/${name}`
    : `${HOME}/Projects/${of}/.claude/worktrees/${name.slice(of.length + 1)}`;

const DEV = ["bun", "run", "dev"];

/** A stopped project that ran before. */
export const ranBefore = (name: string, settings: Settings = {}): ProjectStatus =>
  project(name, {
    state: "stopped",
    start: {
      command: DEV,
      cwd: settings.dir ?? folderOf(name, settings.of),
      guessed: false,
      from: "last",
    },
    lastRun: {},
    ...settings,
  });

export const program = (settings: Partial<Program> = {}): Program => ({
  pid: 61217,
  command: "node",
  dir: `${HOME}/Projects/travel`,
  startedAt: NOW - (5 * HOUR + 2 * MINUTE),
  ...settings,
});

/** `project`: the registered one whose folder it runs in. */
export const heldBy = (name: string, by = program(), project?: string): PortHolder => ({
  kind: "program",
  name,
  program: by,
  ...(project !== undefined && { project }),
});

export const status = (
  projects: ProjectStatus[],
  holder: PortHolder = { kind: "proxy" },
  /** The project that has plain localhost:3000. */
  plain: string | null = null,
): Status => ({
  projects,
  ports: [{ port: 3000, holder }],
  plainLocalhost: plain === null ? [] : [{ port: 3000, name: plain }],
  idleHours: 4,
});

/** The status with this project in place of the one with its name. */
export const withProject = (read: Status, changed: ProjectStatus): Status => ({
  ...read,
  projects: read.projects.map((project) =>
    project.checkout.name === changed.checkout.name ? { ...project, ...changed } : project,
  ),
});

// What the examples in docs/dashboard.md show.

export const accounting = project("accounting", {
  age: 2 * HOUR + 14 * MINUTE,
  pid: 4101,
  usage: uses(412, 2),
});
export const shop = project("shop", {
  age: 38 * MINUTE,
  pid: 4102,
  ports: [["web", 3000, 42003]],
  background: true,
  hasOutput: true,
  usage: uses(1240, 14),
});
/** Its CPU is only known once it was measured twice. */
export const travel = project("travel", {
  state: "starting",
  age: 6 * SECOND,
  pid: 4103,
  usage: uses(96, null),
});
/** Its command is only a guess. */
export const bakery = project("bakery", {
  state: "stopped",
  start: { command: DEV, cwd: `${HOME}/Projects/bakery`, guessed: true, from: "package" },
});
export const gallery = ranBefore("gallery", { ports: [["web", 3005, 42009]] });
export const shopStopped = ranBefore("shop", { ports: [["web", 3000, 42003]] });
export const shopFailed = ranBefore("shop", {
  state: "failed",
  lastRun: { startedAt: NOW - HOUR, endedAt: NOW - 5 * SECOND },
  hasOutput: true,
});

export const everyday = status(
  [accounting, shop, travel, gallery, bakery],
  { kind: "proxy" },
  "accounting",
);
/** shop was stopped two seconds ago, and its new run isn't there yet. */
export const restarting = status(
  [
    accounting,
    {
      ...shop,
      state: "starting",
      restartingSince: NOW - 2 * SECOND,
      checkout: {
        ...shop.checkout,
        run: null,
        restart: {
          ...{ id: "r1", pid: 4120, at: NOW - 2 * SECOND, background: true },
          start: { command: DEV, cwd: `${HOME}/Projects/shop` },
        },
      },
    },
    travel,
    gallery,
    bakery,
  ],
  { kind: "proxy" },
  "accounting",
);
export const held = status([accounting, shop], heldBy("travel"));
/** Two run, and shop is this. */
export const beside = (shop: ProjectStatus): Status =>
  status(
    [accounting, project("travel", { age: 12 * MINUTE }), shop, gallery, bakery],
    { kind: "proxy" },
    "accounting",
  );
/** Two run. The stopped ones are on eleven lines. */
export const manyStopped = status(
  [
    accounting,
    project("travel", { age: 12 * MINUTE }),
    shopStopped,
    ranBefore("bakery-bookings-004196", {
      of: "bakery",
      lastRun: { startedAt: NOW - 24 * HOUR },
    }),
    ranBefore("bakery-calendar-47b45f", { of: "bakery" }),
    gallery,
    bakery,
    ...Array.from({ length: 8 }, (_, i) => ranBefore(`older-${i + 1}`)),
  ],
  { kind: "proxy" },
  "accounting",
);
export const idle = status([
  shopStopped,
  gallery,
  bakery,
  ranBefore("travel"),
  ranBefore("accounting"),
  ...Array.from({ length: 7 }, (_, i) => ranBefore(`older-${i + 1}`)),
]);
/** A program of another user, say. */
export const unseen = status([accounting, shop], { kind: "unknown" });
export const manyWorktrees = status([
  accounting,
  shop,
  project("shop-party-supplies-acec8e", {
    age: 12 * MINUTE,
    of: "shop",
    ports: [["web", 3000, 42007]],
  }),
  travel,
  project("shop-compare-all-sizes-8bb141", { state: "stopped", of: "shop" }),
]);

// What the later ones show: worktrees, setup, extras and resuming.

export const bakery2h = project("bakery", { age: 2 * HOUR + 14 * MINUTE, pid: 4110 });
export const bookings = project("bakery-bookings-004196", {
  of: "bakery",
  age: 38 * MINUTE,
  pid: 4111,
  ports: [["web", 3000, 42009]],
  background: true,
  hasOutput: true,
  branch: "claude/bookings-split",
});
export const worktrees = status(
  [
    bakery2h,
    bookings,
    project("bakery-calendar-47b45f", {
      of: "bakery",
      state: "starting",
      age: 6 * SECOND,
      pid: 4112,
    }),
    project("gallery-bug-123", { age: 5 * MINUTE, pid: 4113, ports: [["web", 3005, 42011]] }),
    ranBefore("shop"),
    ranBefore("shop-party-supplies-acec8e", { of: "shop" }),
    ranBefore("accounting"),
  ],
  { kind: "proxy" },
  "bakery",
);

const isGone = { state: "stopped", gone: true, lastRun: {} } as const;
export const withGone = status([
  bakery2h,
  ranBefore("shop"),
  project("bakery-photo-grid", { of: "bakery", ...isGone }),
  project("bakery-photo-group", { of: "bakery", ...isGone }),
  project("gallery-bug-123", { of: "gallery", ...isGone, ports: [["web", 3005, 42011]] }),
  ranBefore("accounting"),
]);

export const CONVEX = { name: "dev:convex", command: ["bun", "run", "dev:convex"] };
/** Those of shop, as readScripts gives them. */
export const SCRIPTS: Script[] = [
  ["dev", "bun --filter web dev"],
  ["dev:convex", "bun --filter web dev:convex"],
  ["build", "bun --filter web build"],
  ["test", "bun test"],
  ["typecheck", "tsc --noEmit"],
].map(([name = "", text = ""]) => ({ name, text, command: ["bun", "run", name] }));

/** shop starts dev:convex alongside, and so does its worktree, where somebody chose that. */
export const bothChosen = status([
  ranBefore("shop", { setup: { extras: [CONVEX] } }),
  ranBefore("shop-party-supplies-acec8e", { of: "shop", setup: { extras: [CONVEX] } }),
]);

/** Those of a project that can also run with a backend on this computer. */
export const LOCAL_SCRIPTS: Script[] = [
  ...SCRIPTS.slice(0, 2),
  { name: "dev:local", text: "node scripts/dev-local.mjs", command: ["bun", "run", "dev:local"] },
  ...SCRIPTS.slice(2),
];

const inShop = { of: "shop", state: "stopped" } as const;
const localStart = (name: string): ProjectStatus["start"] => ({
  command: ["bun", "run", "dev:local"],
  cwd: folderOf(name, "shop"),
  guessed: false,
  from: "worktrees",
});
/** shop, whose worktrees start with something else. The last one doesn't have that script. */
export const forWorktrees = (worktreeScript?: string): Status =>
  status([
    ranBefore("shop", {
      isMain: true,
      setup: { start: { command: DEV, cwd: `${HOME}/Projects/shop` }, extras: [CONVEX] },
      start: {
        command: DEV,
        cwd: `${HOME}/Projects/shop`,
        extras: [CONVEX],
        guessed: false,
        from: "setup",
      },
      ...(worktreeScript !== undefined && { worktreeScript }),
    }),
    ...(worktreeScript === undefined
      ? []
      : [
          ranBefore("shop-party-supplies-acec8e", {
            ...inShop,
            start: localStart("shop-party-supplies-acec8e"),
            worktreeChoice: { script: worktreeScript, main: "shop" },
          }),
          project("shop-old-sizes-8bb141", {
            ...inShop,
            worktreeChoice: { script: worktreeScript, main: "shop", isMissing: true },
          }),
        ]),
  ]);

/** Three run, and shop's dev:convex is in this state. */
export const besideConvex = (state: ExtraRun["state"]): Status =>
  status(
    [
      accounting,
      project("shop", {
        age: 38 * MINUTE,
        pid: 4102,
        ports: [["web", 3000, 42003]],
        background: true,
        hasOutput: true,
        beside: [{ name: CONVEX.name, state }],
      }),
      project("travel", { age: 12 * MINUTE }),
      gallery,
      bakery,
    ],
    { kind: "proxy" },
    "accounting",
  );

const DAY = 24 * HOUR;
const start = { command: DEV, cwd: `${HOME}/Projects/accounting`, extras: [CONVEX] };
/** After a restart of the Mac: three of these ran before. */
export const restarted: Status = {
  ...status([
    ranBefore("accounting", {
      setup: { extras: [CONVEX] },
      start: { ...start, guessed: false, from: "last" },
      lastRun: { ...start, startedAt: NOW - DAY },
    }),
    ranBefore("bakery-bookings-004196", { of: "bakery" }),
    ranBefore("bakery"),
    gallery,
    ranBefore("shop"),
    ...Array.from({ length: 7 }, (_, i) => ranBefore(`older-${i + 1}`)),
  ]),
  resume: ["accounting", "bakery-bookings-004196", "gallery"],
};

export const evening = status(
  [
    project("accounting", { age: 2 * HOUR + 14 * MINUTE, pid: 4101, background: true }),
    bookings,
    project("gallery", { age: 12 * MINUTE, pid: 4114, ports: [["web", 3005, 42011]] }),
    ranBefore("shop"),
    ranBefore("bakery"),
  ],
  { kind: "proxy" },
  "accounting",
);

// What the last ones show: what goes wrong, and what nobody uses.

const PROXY = { kind: "proxy" } as const;

export const wrongPort = status(
  [
    accounting,
    project("recipe-book", {
      state: "starting",
      age: 12 * SECOND,
      pid: 4120,
      background: true,
      hasOutput: true,
      wrongPort: {
        expected: [3000],
        found: [5100],
        file: `${HOME}/Projects/recipe-book/portmates.json`,
        config: '{ "apps": { "web": { "port": 5100 } } }',
        shared: false,
        isGuess: false,
        choose: { name: "recipe-book", port: 5100, isMain: false },
      },
    }),
    ranBefore("shop"),
    gallery,
  ],
  PROXY,
  "accounting",
);
const [, recipes] = wrongPort.projects;
/** With other things true of that project, and of its port. */
export const wrongWith = (
  {
    choose,
    ...port
  }: Omit<Partial<WrongPort>, "choose"> & { choose?: WrongPort["choose"] | null } = {},
  background = true,
): Status => {
  if (!recipes?.wrongPort || !recipes.checkout.run) throw new Error("It has no wrong port");
  const { choose: before, ...rest } = recipes.wrongPort;
  const chosen = choose === undefined ? before : choose;
  return withProject(wrongPort, {
    ...recipes,
    checkout: { ...recipes.checkout, run: { ...recipes.checkout.run, background } },
    wrongPort: { ...rest, ...(chosen && { choose: chosen }), ...port },
  });
};
/** Its portmates.json names the port, so that has to be changed. */
export const inFile = wrongWith({ choose: null });

/** Six ports have a project, and shop has two of them. */
export const manyPorts: Status = {
  ...status([
    accounting,
    project("shop", {
      age: 38 * MINUTE,
      pid: 4102,
      ports: [
        ["web", 3001, 42003],
        ["admin", 3002, 42004],
      ],
      background: true,
      hasOutput: true,
      usage: uses(1240, 14),
    }),
    project("docs", { age: 26 * HOUR, pid: 4130, ports: [["web", 4321, 42005]] }),
    project("notes", { age: 5 * MINUTE, pid: 4131, ports: [["web", 5173, 42006]] }),
    project("tickets", { age: 3 * MINUTE, pid: 4132, ports: [["web", 8787, 42007]] }),
    bakery,
  ]),
  ports: [3000, 3001, 3002, 4321, 5173, 8787].map((port) => ({ port, holder: { kind: "proxy" } })),
  plainLocalhost: [
    { port: 3000, name: "accounting" },
    { port: 3001, name: "shop" },
    { port: 4321, name: "docs" },
    { port: 5173, name: "notes" },
  ],
};

const accountingAtLogin = project("accounting", {
  age: 2 * HOUR + 14 * MINUTE,
  pid: 4101,
  background: true,
  hasOutput: true,
  usage: uses(412, 2),
  autostart: true,
});
/** Two start at login, and one of those doesn't run. */
export const atLogin = status(
  [
    accountingAtLogin,
    shop,
    ranBefore("gallery", { ports: [["web", 3005, 42009]], autostart: true }),
    bakery,
  ],
  PROXY,
  "accounting",
);
/** Only what starts at login runs. Two others ran before the Mac was restarted. */
export const backAtLogin: Status = {
  ...status(
    [
      accountingAtLogin,
      ranBefore("shop", { lastRun: { startedAt: NOW - 24 * HOUR } }),
      ranBefore("bakery", { lastRun: { startedAt: NOW - 24 * HOUR } }),
      gallery,
    ],
    PROXY,
    "accounting",
  ),
  resume: ["shop", "bakery"],
};

const strayTravel = program({ pid: 82_999, startedAt: NOW - 25 * MINUTE });
/** travel holds the port, and Portmates knows how to start it. */
export const outside = status(
  [accounting, shop, ranBefore("travel")],
  heldBy("travel", strayTravel, "travel"),
);

export const BARE = "shop-party-supplies-acec8e";
const chosen = { command: DEV, cwd: folderOf(BARE, "shop") };
/** A worktree that has no packages of its own. Its command was chosen, so enter doesn't ask. */
export const withBare = status(
  [
    accounting,
    ranBefore("shop"),
    project(BARE, {
      of: "shop",
      state: "stopped",
      branch: "claude/party-supplies",
      setup: { start: chosen, extras: [] },
      start: { ...chosen, guessed: false, from: "setup" },
      hasOutput: true,
    }),
    gallery,
  ],
  PROXY,
  "accounting",
);

const galleryRuns = (settings: Settings) =>
  project("gallery", {
    age: 5 * HOUR + 40 * MINUTE,
    pid: 4121,
    ports: [["web", 3005, 42001]],
    background: true,
    hasOutput: true,
    branch: "main",
    ...settings,
  });
const withGallery = (settings: Settings) =>
  status(
    [accounting, galleryRuns(settings), shop, ranBefore("bakery"), ranBefore("travel")],
    PROXY,
    "accounting",
  );
export const unused = withGallery({ unused: 3 * HOUR });
export const keptOn = withGallery({ keepOn: true });
export const idleStopped = status(
  [
    project("accounting", { age: 4 * HOUR + 20 * MINUTE, pid: 4101 }),
    project("shop", { age: 2 * HOUR + 44 * MINUTE, pid: 4102, background: true }),
    ranBefore("gallery", {
      ports: [["web", 3005, 42001]],
      branch: "main",
      hasOutput: true,
      lastRun: { startedAt: NOW - 9 * HOUR, endedAt: NOW - HOUR, idle: true, idleHours: 4 },
    }),
    ranBefore("bakery"),
    ranBefore("travel"),
  ],
  PROXY,
  "accounting",
);

// What the ones about stopped worktrees show.

const EARLIER = [3, 6, 6, 7, 8, 9];
const worktreesOf = (main: string, names: string[], settings: Settings = {}): ProjectStatus[] =>
  names.map((name, i) =>
    ranBefore(`${main}-${name}`, {
      of: main,
      branch: `claude/${name}`,
      hasOutput: true,
      lastRun: { startedAt: NOW - (EARLIER[i] ?? 9) * DAY },
      ...settings,
    }),
  );
/** Six stopped worktrees of bakery. All but the first are finished. */
export const bakeryWorktrees = worktreesOf("bakery", [
  "opening-hours-5fa531",
  "order-form-82a02d",
  "delivery-dates-226ecf",
  "price-list-c27fd5",
  "photo-sizes-b26d3d",
  "gift-cards",
]);
/** What the dashboard knows when these are finished, and their work is in main. */
export const finishedIn = (
  projects: ProjectStatus[],
  main: string | null = "main",
): NonNullable<DashboardStatus["finished"]> =>
  new Map(projects.map(({ checkout }) => [checkout.name, { main }]));

/** Two run. The stopped ones have nineteen worktrees, and stand on eight lines. */
export const families: DashboardStatus = {
  ...status([
    project("tickets", {
      age: 14 * HOUR + 20 * MINUTE,
      ports: [["web", 4519, 42021]],
      background: true,
      autostart: true,
      usage: uses(312, 1),
    }),
    project("accounting", { age: 5 * HOUR + 12 * MINUTE, usage: uses(1130, 4) }),
    ...worktreesOf("tickets", ["a", "b", "c", "d", "e", "f", "g", "h"], {
      ports: [["web", 4519, 42022]],
    }),
    ranBefore("travel"),
    ...worktreesOf("travel", ["maps", "hotels"]),
    ranBefore("shop"),
    ranBefore("gallery", { ports: [["web", 3005, 42009]] }),
    ranBefore("shop-try"),
    ranBefore("bakery", {
      hasOutput: true,
      lastRun: {
        startedAt: NOW - 2 * DAY - 6 * HOUR,
        endedAt: NOW - 2 * DAY,
        idle: true,
        idleHours: 4,
      },
    }),
    ...bakeryWorktrees,
    ranBefore("notes"),
    ...worktreesOf("notes", ["search", "tags"]),
    ranBefore("weather"),
  ]),
  ports: [3000, 4519].map((port) => ({ port, holder: { kind: "proxy" } })),
  finished: finishedIn(bakeryWorktrees.slice(1)),
};
const SIZES = [268, 78, 37, 12];
/** What cleaning up bakery would do then. */
export const PREVIEW: Preview = {
  worktrees: bakeryWorktrees.slice(1, 5).map(({ checkout: { name, dir } }, i) => ({
    dir,
    name,
    size: (SIZES[i] ?? 1) * MB,
    files: i === 0 ? ["infra/keys/dev.json", "infra/keys/test.json"] : [],
    isFresh: false,
  })),
  staying: [{ name: "bakery-gift-cards", why: "a program works in it: zsh" }],
  branches: Array.from({ length: 34 }, (_, i) => ({ name: `old-${i}`, commit: `${i}` })),
  main: "main",
};

const MORNING = NOW - 8 * HOUR;
const needs = (name: string, days: number, about: Partial<NeedsYou>): NeedsYou => ({
  dir: `${HOME}/Projects/${name.replace("-", "/.claude/worktrees/")}`,
  name,
  usedAt: NOW - days * DAY,
  unsaved: [],
  missing: 0,
  programs: [],
  branch: `claude/${name}`,
  main: "main",
  ...about,
});
const kept = (name: string, size: number, about: Partial<KeptWorktree> = {}): KeptWorktree => ({
  version: 1,
  kind: "worktree",
  id: `id-${name}`,
  at: MORNING,
  mainDir: `${HOME}/Projects/bakery`,
  main: "bakery",
  name: `bakery-${name}`,
  dir: `${HOME}/Projects/bakery/.claude/worktrees/${name}`,
  commit: "34c6cc6412345678",
  isIn: "main",
  branch: { name: `claude/${name}`, commit: "34c6cc6412345678" },
  size: size * MB,
  files: [],
  own: [],
  deleted: [],
  ...about,
});
const chromes = [8344, 8345, 8346, 8347].map((pid) => ({
  pid,
  startedAt: MORNING,
  name: "Google Chrome",
}));

/** The morning after clean-up was turned on for bakery, notes and travel. */
export const cleaned: DashboardStatus = {
  ...families,
  projects: families.projects
    .filter(({ checkout }) => !finishedIn(bakeryWorktrees.slice(1)).has(checkout.name))
    .map((one) =>
      ["bakery", "notes", "travel"].includes(one.checkout.name)
        ? { ...one, checkout: { ...one.checkout, cleanUp: true as const } }
        : one,
    ),
  finished: new Map(),
  cleanUps: {
    reports: [
      { name: "bakery", worktrees: 3, branches: 37, freed: 383 * MB, needs: [] },
      {
        name: "notes",
        needs: [
          needs("notes-search", 8, {
            unsaved: [{ path: "e2e/probe.spec.ts", how: "new" as const }],
          }),
          needs("notes-old-tags", 15, { missing: 2 }),
        ],
      },
      { name: "travel", needs: [needs("travel-maps", 3, { programs: chromes })] },
    ].map(({ name, ...report }) => ({
      ...{ top: `${HOME}/Projects/${name}`, name, at: MORNING },
      ...{ worktrees: 0, branches: 0, freed: 0, problems: [] },
      ...report,
    })),
    kept: [
      kept("order-form-82a02d", 268, {
        files: ["infra/keys/dev.json", "infra/keys/test.json"],
        own: ["infra/keys/dev.json", "infra/keys/test.json"],
      }),
      kept("delivery-dates-226ecf", 78),
      kept("price-list-c27fd5", 37),
      {
        ...{ version: 1, kind: "branches", id: "id-branches", at: MORNING },
        ...{ mainDir: `${HOME}/Projects/bakery`, main: "bakery", branches: PREVIEW.branches },
      },
    ],
  },
};

/** The keys that select bakery in it. */
export const TO_BAKERY = [..."jjjjjjj"];

// Without a terminal

const named: Record<string, Key> = {
  up: { kind: "up" },
  down: { kind: "down" },
  left: { kind: "left" },
  right: { kind: "right" },
  enter: { kind: "enter" },
  esc: { kind: "escape" },
  backspace: { kind: "backspace" },
  "ctrl-c": { kind: "interrupt" },
  "page up": { kind: "pageUp" },
  "page down": { kind: "pageDown" },
};
export const key = (name: string): Key => named[name] ?? { kind: "text", text: name };

/** The state with the setup of the selected project open, and these keys pressed in it. */
export const inSetup = (state: State, scripts: Script[], ...keys: string[]): State =>
  keys.reduce(
    (now, name) => press(now, key(name)).state,
    withSetup(press(state, key("e")).state, scripts),
  );

/** On a screen of 100 × 24. */
const PAGE = outputPage({ columns: 100, rows: 24 });
export const press = (state: State, pressed: Key, page: Page = PAGE): Step =>
  states.press(state, pressed, page);
export const pressAll = (state: State, keys: Key[]) => states.pressAll(state, keys, PAGE);

/** The state right after the first read. */
export const opened = (read: Status): State => withStatus(initialState, read);

/** The state after reading this status and pressing these keys, with the opening art gone. */
export const after = (read: DashboardStatus, ...keys: string[]): State =>
  keys.reduce<State>((state, name) => press(state, key(name)).state, {
    ...opened(read),
    opening: false,
  });

export const text = ({ spans }: Line): string => spans.map((span) => span.text).join("");

/** The state with this output open, as it was read. */
export const showing = (state: State, output: string): State => {
  if (!state.output) throw new Error("No output is open");
  return { ...state, output: withText(state.output, output) };
};

export const lines = (state: State, columns = 100, rows = 24): string[] =>
  draw(state, { columns, rows, homeDir: HOME, now: NOW }).map((line) => text(line).trimEnd());

/** An example from docs/dashboard.md, by its place in the file. */
export function example(index: number): string[] {
  const spec = readFileSync(new URL("../../docs/dashboard.md", import.meta.url), "utf8");
  const blocks = [...spec.matchAll(/```text\n([\s\S]*?)\n```/g)];
  const block = blocks[index]?.[1];
  if (block === undefined) throw new Error(`docs/dashboard.md has no example ${index}`);
  return block.split("\n");
}

// With a pretended one

const LAST_RUN = { command: DEV, cwd: HOME, startedAt: NOW, background: true, failed: false };

const namesOf = (checkouts: Checkout[]): string[] => checkouts.map(({ name }) => name);

/** The status with the projects of these names changed. */
const changing = (
  read: Status,
  names: string[],
  change: (checkout: Checkout) => Partial<ProjectStatus>,
): Status => ({
  ...read,
  projects: read.projects.map((project) =>
    names.includes(project.checkout.name) ? { ...project, ...change(project.checkout) } : project,
  ),
});

export type Call = [action: string, ...details: unknown[]];

export interface Dashboard {
  screen: Screen;
  /** Every piece that was written. */
  writes: string[];
  input: PassThrough & { isRaw: boolean };
  calls: Call[];
  /** What the next reads give. */
  status: Status;
  reads: number;
  code: Promise<number>;
  /** What was written to the stream for errors. */
  errors: string;
  /** The codes that the process was ended with. */
  exits: number[];
  type(text: string): void;
  resize(columns: number, rows: number): void;
  /** Waits until a line on the screen matches. */
  shows(pattern: RegExp): Promise<void>;
}

interface Fakes extends Partial<Omit<DashboardOptions, "input" | "output">> {
  status?: Status;
  /** What the terminal answers when asked for its colours. */
  colors?: string;
}

export function open(t: TestContext, { status: first, colors, ...options }: Fakes = {}): Dashboard {
  const input = Object.assign(new PassThrough(), {
    isRaw: false,
    setRawMode(raw: boolean) {
      input.isRaw = raw;
      return input;
    },
  });
  const screen = new Screen(100, 24);
  const writes: string[] = [];
  const output = Object.assign(
    new Writable({
      decodeStrings: false,
      write(chunk, _encoding, done) {
        writes.push(String(chunk));
        screen.write(String(chunk));
        if (colors && String(chunk).includes("\x1b]11;?")) input.write(colors);
        done();
      },
    }),
    { columns: 100, rows: 24 },
  );
  const calls: Call[] = [];
  /** Notes the call, and changes what the next reads give, as the real one does. */
  const note =
    <Details extends unknown[]>(
      action: string,
      change: (status: Status, ...details: Details) => Partial<Status> = () => ({}),
    ) =>
    async (...details: Details) => {
      calls.push([action, ...details]);
      const { status } = dashboard;
      dashboard.status = { ...status, ...change(status, ...details) };
    };
  const setAutostart = note("setAutostart", (status, { name }: Checkout, autostart: boolean) =>
    changing(status, [name], ({ autostart: _, ...checkout }) => ({
      checkout: { ...checkout, ...(autostart && { autostart }) },
    })),
  );
  const saveSetup = note("saveSetup", (status, { name }: Checkout, _: SavedChoice) =>
    changing(status, [name], (checkout) => ({
      checkout: { ...checkout, setup: { extras: [CONVEX] } },
    })),
  );
  const dashboard: Dashboard = {
    screen,
    writes,
    input,
    calls,
    status: first ?? everyday,
    reads: 0,
    code: Promise.resolve(0),
    errors: "",
    exits: [],
    type: (text) => input.write(text),
    resize(columns, rows) {
      Object.assign(output, { columns, rows });
      screen.resize(columns, rows);
      output.emit("resize");
    },
    shows: (pattern) => until(String(pattern), () => pattern.test(screen.text()), screen),
  };
  dashboard.code = runDashboard({
    input: input as unknown as ReadStream,
    output: output as unknown as WriteStream,
    homeDir: HOME,
    color: false,
    async readStatus() {
      dashboard.reads += 1;
      return dashboard.status;
    },
    openWindow: note("open"),
    stopProject: note("stopProject", (status, checkout: Checkout) =>
      withProject(status, { checkout: { ...checkout, run: null }, state: "stopped" }),
    ),
    restartProject: note("restartProject", (status, checkout: Checkout) =>
      withProject(status, {
        checkout: { ...checkout, run: { pid: 4300, startedAt: Date.now(), background: true } },
        state: "starting",
        restartingSince: Date.now(),
      }),
    ),
    startProject: note("startProject", (status, checkout: Checkout, _: StartCommand) =>
      withProject(status, {
        checkout: { ...checkout, run: { pid: 4200, startedAt: Date.now(), background: true } },
        state: "ready",
      }),
    ),
    async readOutput({ name }) {
      return `The output of ${name}\n`;
    },
    stopProgram: note("stopProgram", ({ ports }, _program: Program, _port: number) => ({
      ports: ports.map(({ port }) => ({ port, holder: { kind: "proxy" } })),
    })),
    moveProject: note(
      "moveProject",
      (status, _program: Program, _port: number, checkout: Checkout, _start: StartCommand) => ({
        ...changing(status, [checkout.name], () => ({
          checkout: { ...checkout, run: { pid: 4200, startedAt: Date.now(), background: true } },
          state: "ready",
        })),
        ports: status.ports.map(({ port }) => ({ port, holder: { kind: "proxy" } })),
      }),
    ),
    setKeepOn: note("setKeepOn", (status, { name }: Checkout, keepOn: boolean) =>
      changing(status, [name], ({ keepOn: _, ...checkout }) => ({
        checkout: { ...checkout, ...(keepOn && { keepOn }) },
      })),
    ),
    async setAutostart(checkout, autostart) {
      await setAutostart(checkout, autostart);
      return [];
    },
    setPort: note("setPort", (status, { checkout, port }: PortAction) =>
      changing(status, [checkout.name], () => ({
        checkout: {
          ...checkout,
          ports: checkout.ports.map((each) => ({ ...each, publicPort: port })),
          run: { pid: 4200, startedAt: Date.now(), background: true },
        },
        state: "ready",
        wrongPort: undefined as never,
      })),
    ),
    setDefault: note("setDefault", (status, name: string | null, ports: number[]) => ({
      plainLocalhost: [
        ...(status.plainLocalhost ?? []).filter(({ port }) => !ports.includes(port)),
        ...(name === null ? [] : ports.map((port) => ({ port, name }))),
      ],
    })),
    forget: note("forget", ({ projects }, { name }: Checkout) => ({
      projects: projects.filter(({ checkout }) => checkout.name !== name),
    })),
    readScripts: async () => SCRIPTS,
    readInstall: async () => null,
    async saveSetup(checkout, choice) {
      await saveSetup(checkout, choice);
      return [];
    },
    resume: note("resume", (status, checkouts: Checkout[]) =>
      changing({ ...status, resume: [] }, namesOf(checkouts), (checkout) => ({
        checkout: { ...checkout, run: { pid: 4200, startedAt: Date.now(), background: true } },
        state: "ready",
      })),
    ),
    stopAll: note("stopAll", (status, checkouts: Checkout[]) =>
      changing({ ...status, resume: namesOf(checkouts) }, namesOf(checkouts), (checkout) => ({
        checkout: { ...checkout, run: null, lastRun: LAST_RUN },
        state: "stopped",
      })),
    ),
    clear: note("clear", ({ projects }, checkouts: Checkout[], _finished: Checkout[]) => ({
      projects: projects.filter(({ checkout }) => !namesOf(checkouts).includes(checkout.name)),
    })),
    previewCleanUp: async () => ({ worktrees: [], staying: [], branches: [], main: "main" }),
    cleanUp: async (action) => {
      calls.push(["cleanUp", action]);
      return [];
    },
    errors: {
      write(text) {
        dashboard.errors += text;
      },
    },
    exit: (code) => dashboard.exits.push(code),
    ...options,
  });
  t.after(async () => {
    // The terminal goes away, which ends it in every state.
    input.emit("close");
    await dashboard.code.catch(() => {});
  });
  return dashboard;
}

/** Waits for a condition; the time limit only decides when a broken test gives up. */
export async function until(
  what: string,
  check: () => boolean,
  screen?: { text(): string },
): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting for ${what}\n${screen?.text()}`);
    await delay(5);
  }
}
