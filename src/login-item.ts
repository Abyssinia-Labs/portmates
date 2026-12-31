import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, uptime, userInfo } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMissing } from "./config.ts";
import { home } from "./paths.ts";
import { PortmatesError } from "./types.ts";

export const LABEL = "com.portmates.login";
/** What System Settings calls it: macOS shows the name of the program that a login item runs. */
export const ITEM_NAME = "portmates-login";
/** The last line of a start at login that came to its end, whatever became of each project. */
export const FINISHED = "Finished.";

const SETTINGS = "System Settings > General > Login Items & Extensions";
/** How long the person's shell may take before the script goes on without it. */
const SHELL_SECONDS = 30;
/** A start at login has ended by then: a slow shell and slow projects take less together. */
const BUSY_MS = 120_000;
/** The script's exit code when it finds Portmates, but not through the person's shell. */
const WITHOUT_SHELL = 3;

/** "no shell": Portmates starts, but without what the person's shell sets up, such as PATH. */
export type Found = "yes" | "no shell" | "no";

/** What macOS runs for Portmates: this at login, and clean-up once a day. */
export interface Agent {
  label: string;
  itemName: string;
  /** What the script says about itself. */
  about: string;
  /** What it runs, and the command that shows whether this Portmates knows that. */
  command: string;
  knows: string;
  log: string;
  /** What goes without the PATH when the person's shell doesn't start. */
  whatRuns: string;
  /** Further lines of the plist: when it runs. */
  when: string;
}

const LOGIN: Agent = {
  label: LABEL,
  itemName: ITEM_NAME,
  about: `# Portmates' login item. macOS runs it once when you log in. It starts the projects that you
# chose with "portmates autostart on", and ends. Portmates wrote this file, and removes it
# together with the last of those projects.`,
  command: "autostart run",
  knows: "autostart --help",
  log: "login.log",
  whatRuns: "the projects go",
  when: "",
};

/** The one macOS login item, there only while a project is marked to start at login. */
export interface LoginItem {
  /** Puts it in place, or renews it. Starts nothing: macOS runs it from the next login on. */
  install(): Promise<void>;
  /** None is fine. One that belongs to another PORTMATES_HOME is left alone. */
  remove(): Promise<void>;
  /** What is wrong with it, for the person. `marked`: the names of the projects it is for. */
  problems(marked: string[]): Promise<string[]>;
  /** Whether a login would find Portmates. Goes the same way as a login, and starts no project. */
  check(): Promise<Found>;
}

export interface LoginItemOptions {
  /** Where macOS looks for a person's login items. */
  agents?: string;
  launchctl?: string;
  /** The Node and the Portmates to use when the person's shell doesn't lead to them. */
  nodes?: string[];
  cli?: string;
  shell?: string;
  shellSeconds?: number;
  /** When this Mac was started, in ms. */
  bootedAt?: number;
}

export function openLoginItem(options: LoginItemOptions = {}): LoginItem {
  const {
    agents = join(homedir(), "Library", "LaunchAgents"),
    launchctl = "/bin/launchctl",
    bootedAt = Date.now() - uptime() * 1000,
  } = options;
  const plist = join(agents, `${LABEL}.plist`);
  const folder = resolve(home());
  const script = join(folder, ITEM_NAME);
  const log = join(folder, "login.log");
  const isOurs = (text: string) => text.includes(`<string>${xml(script)}</string>`);

  return {
    async install() {
      const there = await textOf(plist);
      if (there !== null && !isOurs(there)) {
        throw new PortmatesError(
          "Nothing was changed, because there is already a login item for another Portmates " +
            `folder than ${folder}. If you don't need that one, delete it and try again:\n${plist}`,
        );
      }
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await write(script, scriptText(LOGIN, placesFor(options)), 0o700);
        // What it says is about the item that this one replaces.
        await rm(log, { force: true });
        await mkdir(agents, { recursive: true });
        await write(plist, plistText(LOGIN, script), 0o644);
      } catch (error) {
        throw new PortmatesError(
          `The login item can't be written, so nothing was changed: ${(error as Error).message}`,
        );
      }
    },

    async remove() {
      const there = await textOf(plist);
      if (there !== null && isOurs(there)) await rm(plist, { force: true });
      await rm(script, { force: true });
      await rm(log, { force: true });
    },

    async problems([name]) {
      const there = await textOf(plist);
      if (name === undefined) {
        if (there === null || !isOurs(there)) return [];
        return [
          `No project starts at login, but the login item is still there. Delete it: ${plist}`,
        ];
      }
      const renew = `Put it right with \`portmates autostart on ${name}\`.`;
      if (there === null) return [`Nothing starts at login: the login item is missing. ${renew}`];
      if (!isOurs(there)) {
        return [
          "Nothing starts at login: the login item there is for another Portmates folder. " +
            `Delete it: ${plist}\nThen run \`portmates autostart on ${name}\`.`,
        ];
      }
      const text = await textOf(script);
      if (text === null) return [`Nothing starts at login: ${script} is missing. ${renew}`];
      if (there !== plistText(LOGIN, script) || !isCurrent(LOGIN, text)) {
        return [`The login item was changed, or is another version's. ${renew}`];
      }
      if (await isTurnedOff(launchctl, LABEL)) {
        return [
          `Nothing starts at login: ${ITEM_NAME} is turned off. Turn it on in ${SETTINGS}. If it ` +
            `is on there, run: launchctl enable ${domain()}/${LABEL}`,
        ];
      }

      const since = (await stat(plist)).mtimeMs;
      const ranAt = (await stat(log).catch(() => null))?.mtimeMs ?? 0;
      if (Math.max(since, ranAt) < bootedAt) {
        return [
          `The login item hasn't run since this Mac was restarted. See whether ${ITEM_NAME} is ` +
            `turned on in ${SETTINGS}. \`portmates autostart run\` starts the projects now.`,
        ];
      }
      if (ranAt === 0 || Date.now() - ranAt < BUSY_MS) return [];
      const lines = ((await textOf(log)) ?? "").split("\n").filter((line) => line.trim() !== "");
      if (lines.includes(FINISHED)) return [];
      const said = lines
        .slice(-3)
        .join("\n")
        .replace(/[^\P{Cc}\n]/gu, "?");
      return [`Your projects weren't started at the last login:\n${said || "It didn't say why."}`];
    },

    check: () => checkScript(script, options.shell),
  };
}

/** Whether the script would find Portmates when macOS runs it. */
export async function checkScript(script: string, ownShell?: string): Promise<Found> {
  const { username, shell } = userInfo();
  const child = spawn("/bin/sh", [script, "check"], {
    // In a session of its own, or an interactive shell would reach for this terminal.
    detached: true,
    stdio: "ignore",
    cwd: "/",
    // No more than what macOS gives a login item.
    env: {
      HOME: homedir(),
      USER: username,
      LOGNAME: username,
      SHELL: ownShell ?? shell ?? "/bin/zsh",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
  });
  const code = await new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", resolve);
  });
  return code === 0 ? "yes" : code === WITHOUT_SHELL ? "no shell" : "no";
}

export const domain = (): string => `gui/${process.getuid?.()}`;

/** When macOS doesn't say, it isn't. What happened after the last restart tells then. */
export async function isTurnedOff(launchctl: string, label: string): Promise<boolean> {
  const listed = await new Promise<string>((resolve) => {
    execFile(launchctl, ["print-disabled", domain()], { timeout: 5000 }, (error, stdout) =>
      resolve(error ? "" : stdout),
    );
  });
  // Older versions of macOS say "true" instead of "disabled".
  return listed
    .split("\n")
    .some((line) => line.includes(`"${label}"`) && /=> (disabled|true)\b/.test(line));
}

interface Places {
  nodes: string[];
  cli: string;
  /** Only when it isn't the usual one. */
  home: string | null;
  shellSeconds: number;
}

export function placesFor({ nodes, cli, shellSeconds = SHELL_SECONDS }: LoginItemOptions): Places {
  // cli.ts next to this file, or cli.js in the build.
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return {
    nodes: nodes ?? ownNodes(),
    cli: cli ?? fileURLToPath(new URL(`./cli.${extension}`, import.meta.url)),
    home: process.env.PORTMATES_HOME === undefined ? null : resolve(home()),
    shellSeconds,
  };
}

/**
 * This Node as PATH leads to it, and as the file it is. An update can take away either:
 * Homebrew's has the version in its folder, and some version managers make a PATH per terminal.
 */
function ownNodes(): string[] {
  const { execPath } = process;
  const onPath = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, "node"))
    .find((file) => {
      try {
        return realpathSync(file) === realpathSync(execPath);
      } catch {
        return false;
      }
    });
  return [...new Set([onPath ?? execPath, execPath])];
}

/** Whether this version of Portmates would write the same, with the places that are in it. */
export function isCurrent(agent: Agent, text: string): boolean {
  try {
    const line = text.split("\n").find((line) => line.startsWith(PLACES)) ?? "";
    return text === scriptText(agent, JSON.parse(line.slice(PLACES.length)));
  } catch {
    return false;
  }
}

const PLACES = "# places: ";

/**
 * What the login item runs. A login has none of the variables that a terminal has, such as the
 * PATH with bun or nvm's node. So this starts the person's own shell as a terminal would, and
 * goes on inside it. The Portmates and the Node it finds there are the ones a terminal uses at
 * that moment, so they can be updated or moved. The places written down here are for when that
 * shell doesn't lead to them. Nothing else from the environment is written down.
 */
export function scriptText(
  { about, command, knows, log, whatRuns }: Agent,
  { nodes, cli, home, shellSeconds }: Places,
): string {
  return `#!/bin/sh
${about}
${PLACES}${JSON.stringify({ nodes, cli, home, shellSeconds })}

# $1: the exit code of a check that finds Portmates.
go_on() {
  found=$1
  mode=$PORTMATES_LOGIN_MODE
  unset PORTMATES_LOGIN_MODE PORTMATES_LOGIN_FILE PORTMATES_LOGIN_TURN
${home === null ? "" : `  export PORTMATES_HOME=${quoted(home)}\n`}
  # One that is there can still be too old, or have a Node that is.
  set -- portmates
  if ! "$@" ${knows} >/dev/null 2>&1; then
    set --
    for node in ${nodes.map(quoted).join(" ")}; do
      if "$node" ${quoted(cli)} ${knows} >/dev/null 2>&1; then
        # The projects need it too, and npm, which is beside it.
        export PATH="$PATH:\${node%/*}"
        set -- "$node" ${quoted(cli)}
        break
      fi
    done
  fi
  if [ $# -eq 0 ]; then
    echo "Portmates wasn't found, or no Node that is new enough for it."
    echo "Install it again with: npm install -g portmates"
    echo "Then see what \\\`portmates doctor\\\` says."
    exit 1
  fi
  [ "$mode" = check ] && exit "$found"
  exec "$@" ${command}
}

if [ -n "\${PORTMATES_LOGIN_TURN-}" ]; then
  # Inside the person's shell now, unless that took too long.
  mkdir "$PORTMATES_LOGIN_TURN" 2>/dev/null || exit 1
  [ "$PORTMATES_LOGIN_MODE" = check ] || exec >>"\${0%/*}/${log}" 2>&1
  go_on 0
fi

export PORTMATES_LOGIN_MODE="\${1-login}" PORTMATES_LOGIN_FILE="$0" PORTMATES_LOGIN_TURN="$0.$$"
if [ "$PORTMATES_LOGIN_MODE" = check ]; then
  exec >/dev/null 2>&1 </dev/null
else
  (umask 077 && : >"\${0%/*}/${log}")
  exec >>"\${0%/*}/${log}" 2>&1 </dev/null
fi
[ -n "\${SHELL-}" ] ||
  SHELL=$(dscl . -read "/Users/$(id -un)" UserShell 2>/dev/null | sed 's/^UserShell: //')
[ -x "$SHELL" ] || SHELL=/bin/zsh
export SHELL LANG="\${LANG:-en_US.UTF-8}"

# What the shell prints is dropped: it could be anything.
"$SHELL" -l -i -c 'exec /bin/sh "$PORTMATES_LOGIN_FILE"' >/dev/null 2>&1 &
shell=$!
looks=0
while [ $looks -lt ${Math.ceil(shellSeconds * 10)} ] && kill -0 $shell 2>/dev/null; do
  [ -d "$PORTMATES_LOGIN_TURN" ] && break
  sleep 0.1
  looks=$((looks + 1))
done
# Only one of the two gets to make this folder, and goes on.
if mkdir "$PORTMATES_LOGIN_TURN" 2>/dev/null; then
  { kill -9 $shell; wait $shell; } 2>/dev/null
  rmdir "$PORTMATES_LOGIN_TURN"
  echo "Your shell ($SHELL) didn't start as in a terminal, so ${whatRuns} without its PATH."
  go_on ${WITHOUT_SHELL}
fi
wait $shell
code=$?
rmdir "$PORTMATES_LOGIN_TURN"
exit $code
`;
}

/** ProcessType: without it, macOS slows down everything that a login item starts. */
export const plistText = (
  { label, when }: Agent,
  script: string,
): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${label}</string>
	<key>ProgramArguments</key>
	<array>
		<string>${xml(script)}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>AbandonProcessGroup</key>
	<true/>
${when}</dict>
</plist>
`;

const xml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** One word for a shell, whatever is in it. */
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export async function textOf(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** In one step, so that a login never finds half a file. */
export async function write(file: string, text: string, mode: number): Promise<void> {
  const temp = `${file}.${randomUUID()}`;
  try {
    await writeFile(temp, text, { mode });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
