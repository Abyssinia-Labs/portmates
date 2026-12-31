import { type ParseArgsConfig, parseArgs } from "node:util";
import { DAILY_NAME, HOUR } from "../clean-up/daily.ts";
import { KEPT_DAYS } from "../clean-up/kept.ts";
import { ITEM_NAME } from "../login-item.ts";
import { IDLE_HOURS, PortmatesError } from "../types.ts";
import { autostart } from "./autostart.ts";
import { cleanUpNow, done, restore } from "./clean-up.ts";
import { type Context, errorText, printable, UsageError } from "./context.ts";
import { dashboard } from "./dashboard.ts";
import { forgetWithFolders } from "./delete-folders.ts";
import { doctor } from "./doctor.ts";
import { forget } from "./forget.ts";
import { idle } from "./idle.ts";
import { list } from "./list.ts";
import { open } from "./open.ts";
import { output } from "./output.ts";
import { restart } from "./restart.ts";
import { resume } from "./resume.ts";
import { run } from "./run.ts";
import { setup } from "./setup.ts";
import { skill } from "./skill.ts";
import { start } from "./start.ts";
import { stop } from "./stop.ts";
import { update } from "./update.ts";
import { use } from "./use.ts";

const HELP = `Portmates runs many projects on the same localhost port, with logins that still work.

Usage: portmates [command]

  (no command)      Open the dashboard, to see, open and stop projects
  run -- <command>  Start this folder's project
  start [name]      Start a project in the background, as it was started last
  setup [name]      Show or choose what a project and its worktrees start, and its port
  output [name]     Show what a project started in the background prints
  stop [name]       Stop a project and everything it started
  stop --all        Stop every project
  restart [name]    Stop a project and start it again in the same way
  resume            Start again what ran before everything was stopped
  idle [hours]      Show or choose when projects that nobody uses are stopped
  autostart         Show or choose which projects start when you log in
  open [name]       Open a project's own browser window
  list              Show the projects and their addresses
  use <name>        Send plain localhost to a project
  use --none        Stop doing that, for all or for one project or port
  doctor            Look for port conflicts and other problems
  skill             Print the instructions for coding agents
  skill install     Install them for Claude Code and Codex
  forget <name>     Remove a project's record and browser profile
  forget --gone     Do that for every project whose folder is gone
  forget --finished Do that for every worktree whose work is in main
                    --delete-folders deletes their folders too
  clean-up          Show what is cleaned up by itself, and what needs you
  clean-up run      Clean up now, in the projects that you chose
  done              Say that this worktree's work is merged, so that it can go
  restore [name]    Bring back what was cleaned up in the last ${KEPT_DAYS} days
  update            Install the latest version of Portmates
  update --check    Only say whether there is one

Options: --help, --version
\`portmates <command> --help\` says more about one command.`;

interface Command {
  help: string;
  options?: NonNullable<ParseArgsConfig["options"]>;
  maxNames: number;
  /** Whether a project's command can follow, after `--`. */
  takesCommand?: boolean;
  /** `command` is what followed `--`, or null. */
  start(
    context: Context,
    names: string[],
    flags: Record<string, unknown>,
    command: string[] | null,
  ): Promise<number>;
}

const COMMANDS: Record<string, Command> = {
  start: {
    help: `Usage: portmates start [name] [--wait [--timeout <seconds>]] [-- <command>]

Starts a project in the background: with what was chosen in \`portmates setup\`,
or else as it was started last. If there is neither, it is a guess, and you are
told so: a worktree starts as its main checkout does, and anything else with its
package.json's dev or start script.
In a worktree, what \`portmates setup --worktrees\` chose for all of them counts before how
it was started last. One that doesn't have that script isn't started with anything else.
Without a name, it starts the project of the current folder.
Starting one that already runs is not an error.

With -- and a command, it starts that instead, in the current folder, or in the
project's folder when you name one. The next start repeats it, unless something
else was chosen in \`portmates setup\`. For a server that isn't a Node program,
write its usual port in braces:
  portmates start -- wrangler dev --port {3000}

--wait also waits until the project answers on every port, and says where. When
another program has the port, or the proxy didn't start, its address doesn't lead to
it: you are told why, and the exit code is 1, though the project runs. If it
ends before that, or takes longer than 120 seconds or --timeout, the exit code is
1, and also as soon as it turns out to use another port than Portmates expects: you
then get the command that puts that right. The project isn't stopped when it
takes too long or uses another port.

A command with a port in braces that isn't the project's isn't started, because no
port would be filled in. You then get the command that sets the project's port.

A worktree isn't started while its dependencies aren't installed. You then get the
command that installs them. With \`portmates setup --install-in-worktrees on\` for its main
checkout, they are installed first. That has 15 minutes, and --timeout counts after it.`,
    options: { wait: { type: "boolean" }, timeout: { type: "string" } },
    maxNames: 1,
    takesCommand: true,
    start: (context, [name], { wait, timeout }, command) =>
      start(context, name, { wait: seconds(wait, timeout), command }),
  },
  setup: {
    help: `Usage: portmates setup [name]
       portmates setup [name] [--start <script>] [--with <script>]...
       portmates setup [name] --none
       portmates setup [name] --worktrees <script>
       portmates setup [name] --worktrees none
       portmates setup [name] --install-in-worktrees on|off
       portmates setup [name] --clean-up on|off
       portmates setup [name] --port <port>
       portmates setup [name] --port none

Shows what starts for a project, what starts in its worktrees, and its port, or chooses
them. What starts is chosen by the names of its package.json's scripts. --start is the
main command. Without it, that stays as it was started last. Each --with starts and stops
together with it, such as dev:convex, and its output goes with the project's. What you
give replaces an earlier choice, and --none removes it.
It counts when Portmates starts the project in the background: \`portmates run\`
runs exactly the command it is given. Your choice is kept by Portmates, not in the
project's files, and only for this folder, not for the repository's other worktrees.

--worktrees is the one script that every worktree of this main checkout starts with, such
as dev:local when dev changes a backend that they share. Without it, they start as the
main checkout does. It is looked up by name in the worktree's own package.json. A worktree
without that script isn't started, and one with a choice of its own keeps that. Only
--worktrees none takes it back: --start, --with and --none leave it alone.

--install-in-worktrees on has every worktree of this main checkout install its packages
when it starts without them, with the package manager of its lockfile, such as
\`npm ci\`. That never changes the lockfile, but it runs the install scripts of the
packages. It installs again when the lockfile changed since. The main checkout is never
installed, and no \`.env.local\` is copied. It is off until you choose it.

--clean-up on has Portmates delete finished worktrees of this main checkout once a day,
without asking, and local branches that are merged. \`portmates clean-up --help\` says
which, and what is kept. It is off until you choose it.

--port is the port that the project is usually on, when that isn't 3000: the one that
its sign-in callback names. Worktrees follow the choice for their main checkout until
they have their own. It also works before the first start, and --port none goes back.
A portmates.json that names ports counts before it. A project with several ports
needs that file. A project that runs keeps its port until its next start.
Without a name, it is the project of the current folder.`,
    options: {
      start: { type: "string" },
      with: { type: "string", multiple: true },
      none: { type: "boolean" },
      worktrees: { type: "string", multiple: true },
      port: { type: "string", multiple: true },
      "install-in-worktrees": { type: "string", multiple: true },
      "clean-up": { type: "string", multiple: true },
    },
    maxNames: 1,
    start: (context, [name], flags) =>
      setup(context, name, {
        start: flags.start as string | undefined,
        extras: (flags.with as string[] | undefined) ?? [],
        none: flags.none === true,
        worktrees: (flags.worktrees as string[] | undefined) ?? [],
        ports: (flags.port as string[] | undefined) ?? [],
        installs: (flags["install-in-worktrees"] as string[] | undefined) ?? [],
        cleanUps: (flags["clean-up"] as string[] | undefined) ?? [],
      }),
  },
  output: {
    help: `Usage: portmates output [name]

Prints what a project started in the background has printed, the last 2 MB at
most. Without a name, it is the project of the current folder.`,
    maxNames: 1,
    start: (context, [name]) => output(context, name),
  },
  stop: {
    help: `Usage: portmates stop [name]
       portmates stop --all

Stops a running project and everything it started, like Ctrl-C in its terminal.
Without a name, it stops the project of the current folder. --all stops every
project, and \`portmates resume\` starts them again.
Stopping one that isn't running is not an error.`,
    options: { all: { type: "boolean" } },
    maxNames: 1,
    start: (context, [name], { all }) => stop(context, name, all === true),
  },
  restart: {
    help: `Usage: portmates restart [name] [--wait [--timeout <seconds>]]

Stops a project with everything it started, and starts it again with the same command,
folder and extras. That is how it runs now, also when it was started with another command
than usual. Without a name, it restarts the project of the current folder.
Open pages, and what they ask for, wait for it. It keeps its address, and plain localhost
if it has that.

One in the background goes on there. One that runs in a terminal starts again in that
terminal. If it was started there by a version of Portmates that can't do that, nothing is
changed, and you are told what to do instead.
A project that doesn't run is started as \`portmates start\` does, and you are told so.

--wait also waits until the project answers on every port, and says where, as with
\`portmates start --wait\`. If it doesn't come back, the exit code is 1.`,
    options: { wait: { type: "boolean" }, timeout: { type: "string" } },
    maxNames: 1,
    start: (context, [name], { wait, timeout }) => restart(context, name, seconds(wait, timeout)),
  },
  resume: {
    help: `Usage: portmates resume

Starts again what ran when everything was stopped together, or when something like
a restart of the Mac ended it, in the last 7 days. Each project starts in the
background, exactly as it was started then. The exit code is 1 when one of them
doesn't start.`,
    maxNames: 0,
    start: (context) => resume(context),
  },
  idle: {
    help: `Usage: portmates idle
       portmates idle <hours>
       portmates idle off
       portmates idle keep [name]
       portmates idle allow [name]

Projects in the background are stopped when nobody has used them for ${IDLE_HOURS} hours,
unless you choose otherwise. Using one means that something connects to it, such as a
browser or curl, or stays connected, as an open page with live reload does. A project
that was stopped like this starts again as usual. One that runs in a terminal is
never stopped.

Alone, it shows what is chosen. <hours> changes it for all projects, such as 8 or 0.5,
and off leaves them all running. keep does that for one project, and allow undoes it.
Without a name, those are about the project of the current folder.
A change also counts for projects that run already, within a few minutes.`,
    maxNames: 2,
    start: (context, [what, name]) => idle(context, what, name),
  },
  autostart: {
    help: `Usage: portmates autostart
       portmates autostart on [name]
       portmates autostart off [name]
       portmates autostart run

Chooses projects that start when you log in to this Mac, such as after a restart.
None does unless you say so. on marks one, and off undoes it. Without a name, those
are about the project of the current folder. Alone, it shows which are marked.

They start in the background as \`portmates start <name>\` starts them, so each needs to
have run here before, or to have its command chosen in \`portmates setup\`. One that
doesn't start is shown as failed, and \`portmates output <name>\` says why.

While at least one is marked, macOS has one login item for all, called ${ITEM_NAME}. It
runs once when you log in, starts them, and ends. run does the same now: it starts the
marked projects that don't run. \`portmates doctor\` checks the login item.`,
    maxNames: 2,
    start: (context, [what, name]) => autostart(context, what, name),
  },
  open: {
    help: `Usage: portmates open [name]

Opens the project's own browser window, where localhost is that project. That is Google
Chrome or, without it, Microsoft Edge, Brave, Vivaldi or Chromium. PORTMATES_CHROME can
name the .app of another one based on Chrome. A project stays with the browser it had first.
Without a name, it opens the project of the current folder.`,
    maxNames: 1,
    start: (context, [name]) => open(context, name),
  },
  list: {
    help: `Usage: portmates list [--json]

Shows the running projects with their addresses and folders, then the names of
the others. When the output goes to another program, each project is one line:
name, running or stopped, addresses and folder, separated by tabs.
--json says more about each: whether it answers yet, its branch, the project it is
a worktree of, its ports, whether it was stopped because nobody used it, and how it
would be started, or which script is missing for that.`,
    options: { json: { type: "boolean" } },
    maxNames: 0,
    start: (context, _names, { json }) => list(context, json === true),
  },
  use: {
    help: `Usage: portmates use <name>
       portmates use --none [name or port]

Sends requests to plain localhost to this project, for tools that can't use an
address like http://<name>.localhost:3000. It counts for the ports that the project
has now. Other ports stay as they are, so each port can have its own project.

--none ends that for all ports, or only for one project or one port:

  portmates use --none shop
  portmates use --none 3000`,
    options: { none: { type: "boolean" } },
    maxNames: 1,
    start: (context, [name], { none }) => use(context, name, none === true),
  },
  doctor: {
    help: `Usage: portmates doctor

Looks for a missing browser, ports held by other programs, servers that don't
listen on their private port, projects whose folder is gone, and a login item or a daily
clean-up that doesn't work. It only reports. The exit code is 1 when it finds a problem. A proxy that still runs from
another build of Portmates is only mentioned.`,
    maxNames: 0,
    start: (context) => doctor(context),
  },
  skill: {
    help: `Usage: portmates skill
       portmates skill install [--yes]

Prints the instructions that tell coding agents to start projects through
Portmates. install writes them to where Claude Code and Codex look for your
skills, after showing where and asking. --yes skips the question.`,
    options: { yes: { type: "boolean", short: "y" } },
    maxNames: 1,
    start: (context, [action], { yes }) => skill(context, action, yes === true),
  },
  forget: {
    help: `Usage: portmates forget <name> [--yes]
       portmates forget --gone [--yes]
       portmates forget --finished [--delete-folders] [--yes]

Removes the project's record, its kept output and its browser profile, with the
logins in it. --gone does that for every project whose folder isn't there any
more, such as deleted worktrees.

--finished does it for every worktree whose work is done: it wasn't started for
2 days, git sees nothing unsaved in it, and its commits are in the main branch, or
were pushed before its remote branch was deleted. It shows which and why.
Portmates only looks at what was fetched last, and never connects to the remote.

The project's own files and branches are not touched, unless --finished comes with
--delete-folders. Then git also deletes the folders of those worktrees, with their
packages and all else that git ignores in them, such as local test data. That
can't be undone. The question names each folder, how much space it frees without
the packages, and what goes with it. Branches always stay. A folder stays when a
program works in it, when it has a file of its own that git ignores, such as
another .env.local, or when anything about it can't be told.

--yes skips the question.`,
    options: {
      yes: { type: "boolean", short: "y" },
      gone: { type: "boolean" },
      finished: { type: "boolean" },
      "delete-folders": { type: "boolean" },
    },
    maxNames: 1,
    start: (context, [name], { yes, gone, finished, "delete-folders": folders }) => {
      const which = { gone: gone === true, finished: finished === true };
      return folders
        ? forgetWithFolders(context, { ...(name && { name }), ...which, yes: yes === true })
        : forget(context, name, yes === true, which);
    },
  },
  "clean-up": {
    help: `Usage: portmates clean-up
       portmates clean-up run

Cleans up after finished work in the projects that you chose with
\`portmates setup <name> --clean-up on\`. No other project is touched. Once a day, at ${HOUR}:00 or
when the Mac wakes after that, macOS runs it, as the item ${DAILY_NAME}. It ends when it is
through. Alone, the command shows how that went, what needs you, and what can come back.
run does it now.

First it asks the remote what was merged, with \`git fetch --prune\`. Then these go:
- Worktrees that nobody used for 2 days, with nothing unsaved and all commits in the main
  branch. Those that Portmates never started count too. git deletes the folder.
- Local branches whose commits are all in the main branch, also after a squash merge, and
  that nobody changed for 2 days. Never the main branch or one that is checked out.
A worktree stays while a program works in it, and when anything about it can't be told.

Everything is kept for ${KEPT_DAYS} days, and \`portmates restore\` brings it back: the commits, and files
that only the worktree had, such as its .env.local or a local database. Packages aren't kept.

A worktree needs you when it has unsaved files and nobody used it for 7 days, when its
commits aren't in main after 14 days, or when a program was left running in it. Nothing
happens to it until you decide, on the dashboard.`,
    options: { daily: { type: "boolean" } },
    maxNames: 1,
    start: (context, [action], { daily }) => cleanUpNow(context, action, daily === true),
  },
  done: {
    help: `Usage: portmates done

Say this in a git worktree as the last step, once its work is merged. It stops the dev
server that Portmates runs there and looks whether anything would be lost. If not, the
folder and its branch go at the next clean-up, without waiting 2 days. If something would, it
says what, changes nothing else, and the exit code is 1.

It only does that in projects where clean-up is on. Elsewhere it says so and does nothing.
It never deletes anything itself, so an agent can go on in its folder until it ends.`,
    maxNames: 0,
    start: (context) => done(context),
  },
  restore: {
    help: `Usage: portmates restore
       portmates restore <name>
       portmates restore <project> --branch <branch>

Brings back a worktree that was cleaned up in the last ${KEPT_DAYS} days: the same folder at the same
commit, on its branch, with the files that only it had. Its packages have to be installed
again. --branch brings back one local branch of a project. Alone, it shows what there is.`,
    options: { branch: { type: "string" } },
    maxNames: 1,
    start: (context, [name], { branch }) => restore(context, name, branch as string | undefined),
  },
  update: {
    help: `Usage: portmates update [--check]

Installs the latest version of Portmates, with the package manager that installed this
one, and says what changed. Projects that run keep running. Instructions for coding
agents that \`portmates skill install\` wrote are brought up to date too, unless
somebody changed them.
--check only says which version is installed and which is the latest.
Portmates never looks for a new version by itself, only when you run this.`,
    options: { check: { type: "boolean" } },
    maxNames: 0,
    start: (context, _names, { check }) => update(context, check === true),
  },
};

/** How long `start --wait` may take, or null when it isn't to wait. */
function seconds(wait: unknown, timeout: unknown): number | null {
  if (timeout === undefined) return wait === true ? 120 : null;
  if (wait !== true) throw new UsageError("--timeout only goes with --wait.");
  const value = /^\d+(\.\d+)?$/.test(String(timeout)) ? Number(timeout) : 0;
  if (value > 0) return value;
  throw new UsageError("--timeout takes a number of seconds above 0, for example --timeout 60.");
}

const RUN_HELP = `Usage: portmates run -- <command>

Starts the project of the current folder, for example:
  portmates run -- bun run dev

Its servers move to private ports by themselves when they are Node programs.
For others, write {3000} where the command takes the port:
  portmates run -- wrangler dev --port {3000}

If the project is usually on another port, choose that once and write that one:
  portmates setup --port 8787`;

/** Runs one command line and resolves with the exit code: 2 for a mistake in the command line. */
export async function main(argv: string[], context: Context): Promise<number> {
  try {
    return await dispatch(argv, context);
  } catch (error) {
    if (!(error instanceof PortmatesError)) throw error;
    context.err(error.message);
    return error instanceof UsageError ? 2 : 1;
  }
}

async function dispatch([name, ...args]: string[], context: Context): Promise<number> {
  const print = (text: string) => {
    context.out(text);
    return 0;
  };
  switch (name) {
    case undefined:
      if (context.terminal) return dashboard(context, context.terminal);
      context.err(HELP);
      return 2;
    case "--help":
    case "-h":
    case "help":
      return print(HELP);
    case "--version":
    case "-v":
      return print(context.version);
    case "run":
      return dispatchRun(args, context);
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    const kind = name.startsWith("-") ? "option" : "command";
    throw new UsageError(
      `There is no ${kind} "${printable(name)}". Run \`portmates --help\` to see them all.`,
    );
  }

  const split = command.takesCommand ? args.indexOf("--") : -1;
  const own = split === -1 ? args : args.slice(0, split);
  const given = split === -1 ? null : args.slice(split + 1);
  const { values, positionals } = parse(name, own, command.options);
  if (values.help) return print(command.help);
  if (given && !given[0]) {
    throw new UsageError(`Which command? Example: portmates ${name} -- bun run dev`);
  }
  if (positionals.length > command.maxNames) {
    const extra = printable(positionals[command.maxNames] ?? "");
    const hint = command.takesCommand ? "Put -- before a project's command. " : "";
    throw new UsageError(`"${extra}" is one too many. ${hint}Run \`portmates ${name} --help\`.`);
  }
  return command.start(context, positionals, values, given);
}

/** Everything after `--` belongs to the project's command and is never read as ours. */
async function dispatchRun(args: string[], context: Context): Promise<number> {
  const split = args.indexOf("--");
  const own = split === -1 ? args : args.slice(0, split);
  const command = split === -1 ? [] : args.slice(split + 1);
  const first = own[0];
  if (first !== undefined && !first.startsWith("-")) {
    throw new UsageError(
      `Put -- before the project's command: portmates run -- ${printable([...own, ...command].join(" "))}`,
    );
  }
  if (parse("run", own).values.help) {
    context.out(RUN_HELP);
    return 0;
  }
  if (command.length === 0) {
    throw new UsageError("Which command starts the project? Example: portmates run -- bun run dev");
  }
  return run(context, command);
}

function parse(name: string, args: string[], options: ParseArgsConfig["options"] = {}) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: { ...options, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    // Node's first sentence says what is wrong; the rest is about its own syntax.
    const problem = printable(errorText(error).split(". ")[0] ?? "");
    throw new UsageError(`${problem}. Run \`portmates ${name} --help\`.`);
  }
}
