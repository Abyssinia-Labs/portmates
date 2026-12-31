/** Has macOS run the clean-up once a day. It ends when it is through, and nothing stays running. */
import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Agent,
  checkScript,
  domain,
  type Found,
  isCurrent,
  isTurnedOff,
  type LoginItemOptions,
  placesFor,
  plistText,
  scriptText,
  textOf,
  write,
} from "../login-item.ts";
import { cleanUpDir, home } from "../paths.ts";
import { PortmatesError } from "../types.ts";

/** The hour at which it runs, or when the Mac wakes after that. */
export const HOUR = 9;
/** What System Settings calls it. */
export const DAILY_NAME = "portmates-clean-up";

const DAILY: Agent = {
  label: "com.portmates.clean-up",
  itemName: DAILY_NAME,
  about: `# Portmates' daily clean-up. macOS runs it once a day. It cleans up finished worktrees in the
# projects that you chose with "portmates setup --clean-up on", and ends. Portmates wrote this
# file, and removes it when no project needs it any more.`,
  command: "clean-up run --daily",
  knows: "clean-up --help",
  log: "clean-up.log",
  whatRuns: "the clean-up goes",
  when: `	<key>StartCalendarInterval</key>
	<dict>
		<key>Hour</key>
		<integer>${HOUR}</integer>
		<key>Minute</key>
		<integer>0</integer>
	</dict>
`,
};

export interface DailyItem {
  /** Puts it in place, or renews it. Returns what may still keep it from running. */
  install(): Promise<string[]>;
  /** None is fine. One that belongs to another PORTMATES_HOME is left alone. */
  remove(): Promise<void>;
  /** What is wrong with it, for the person. `isNeeded`: some project is cleaned up. */
  problems(isNeeded: boolean): Promise<string[]>;
  check(): Promise<Found>;
}

const SETTINGS = "System Settings > General > Login Items & Extensions";

export function openDailyItem(options: LoginItemOptions = {}): DailyItem {
  const { agents = join(homedir(), "Library", "LaunchAgents"), launchctl = "/bin/launchctl" } =
    options;
  const plist = join(agents, `${DAILY.label}.plist`);
  const script = join(resolve(home()), DAILY_NAME);
  const text = plistText(DAILY, script);
  const isOurs = (there: string) => there === text || there.includes(script);

  const problems = async (isNeeded: boolean): Promise<string[]> => {
    const there = await textOf(plist);
    if (!isNeeded) return [];
    const renew = "Put it right with `portmates setup <name> --clean-up on`.";
    if (there === null) return [`Nothing is cleaned up: the daily item is missing. ${renew}`];
    if (!isOurs(there)) {
      return [
        `Nothing is cleaned up: the daily item there is for another Portmates folder. Delete it: ` +
          `${plist}\n${renew}`,
      ];
    }
    const own = await textOf(script);
    if (there !== text || own === null || !isCurrent(DAILY, own)) {
      return [`The daily clean-up was changed, or is another version's. ${renew}`];
    }
    if (await isTurnedOff(launchctl, DAILY.label)) {
      return [
        `Nothing is cleaned up: ${DAILY_NAME} is turned off. Turn it on in ${SETTINGS}. If it is ` +
          `on there, run: launchctl enable ${domain()}/${DAILY.label}`,
      ];
    }
    return [];
  };

  return {
    problems,

    async install() {
      const there = await textOf(plist);
      if (there !== null && !isOurs(there)) {
        throw new PortmatesError(
          "Nothing was changed, because there is already a daily clean-up for another Portmates " +
            `folder than ${resolve(home())}. If you don't need that one, delete it and try again:\n${plist}`,
        );
      }
      const own = await textOf(script);
      const isThere = there === text && own !== null && isCurrent(DAILY, own);
      if (!isThere) {
        try {
          await mkdir(resolve(home()), { recursive: true, mode: 0o700 });
          // It is loaded right away, and would begin at once.
          await noteDay();
          await write(script, scriptText(DAILY, placesFor(options)), 0o700);
          await mkdir(agents, { recursive: true });
          await write(plist, text, 0o644);
        } catch (error) {
          throw new PortmatesError(
            `The daily clean-up can't be set up, so nothing was changed: ${(error as Error).message}`,
          );
        }
        // An earlier version of it may be loaded.
        await run(launchctl, ["bootout", `${domain()}/${DAILY.label}`]);
        await run(launchctl, ["bootstrap", domain(), plist]);
      }
      return problems(true);
    },

    async remove() {
      const there = await textOf(plist);
      if (there !== null && !isOurs(there)) return;
      if (there !== null) await rm(plist, { force: true });
      await rm(script, { force: true });
      // Last, since it ends this very process when that is the daily clean-up.
      if (there !== null) await run(launchctl, ["bootout", `${domain()}/${DAILY.label}`]);
    },

    check: () => checkScript(script, options.shell),
  };
}

/** When it fails, macOS has it from the next login on. */
const run = (program: string, args: string[]): Promise<void> =>
  new Promise((done) => execFile(program, args, { timeout: 10_000 }, () => done()));

const dayFile = (): string => join(cleanUpDir(), "last-day");

/** Notes that it ran today, or doesn't have to. */
export async function noteDay(): Promise<void> {
  await mkdir(cleanUpDir(), { recursive: true, mode: 0o700 });
  await writeFile(dayFile(), "", { mode: 0o600 });
}

/** macOS also runs it at login, since it skips a day on which the Mac was off at that hour. */
export async function isDue(now = Date.now()): Promise<boolean> {
  const last = (await stat(dayFile()).catch(() => null))?.mtimeMs ?? 0;
  return new Date(last).toDateString() !== new Date(now).toDateString();
}
