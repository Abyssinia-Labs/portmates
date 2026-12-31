# Architecture

The exact behaviour of each part, and which files it is in. `src/types.ts` and what
the parts export are the contract between them. If that is wrong or missing something,
change it there instead of working around it, and look at every part that uses it.

| Part                  | Files                                                                                                 | Tests                         |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------- |
| Registry and commands | `src/registry.ts`, `src/config.ts`, `src/cli.ts`, `src/program.ts`, `src/commands/`, `src/status.ts`  | `test/registry/`, `test/cli/` |
| Runner and port hook  | `src/runner.ts`, `src/listeners.ts`, `src/stop.ts`, `src/background.ts`, `src/extras.ts`, `src/hook/` | `test/runner/`                |
| Dashboard             | `src/dashboard.ts`, `src/dashboard/`                                                                  | `test/dashboard/`             |
| Project window        | `src/window.ts` (and `src/window/` if needed)                                                         | `test/window/`                |
| Proxy                 | `src/proxy/`                                                                                          | `test/proxy/`                 |
| Idle servers          | `src/idle.ts`, `src/idle/`                                                                            | `test/idle/`                  |
| Restarting            | `src/restart.ts`, `src/commands/restart.ts`, `src/proxy/restarts.ts`                                  | `test/restart/`, `test/cli/`  |
| Starting at login     | `src/login-item.ts`, `src/commands/autostart.ts`                                                      | `test/login/`, `test/cli/`    |
| Release               | `README.md`, `CHANGELOG.md`, `package.json`, `.github/`                                               | `test/release/`               |
| Agent skill           | `skill/`, `src/commands/skill.ts`                                                                     | `test/skill/`                 |
| Updating              | `src/commands/update.ts`, `src/commands/package-managers.ts`                                          | `test/update/`                |
| Packages of worktrees | `src/dependencies.ts`, `src/install.ts`, `src/installer.ts`, `src/dashboard/install.ts`               | `test/runner/`, `test/cli/`   |
| Memory and CPU        | `src/usage.ts`                                                                                        | `test/cli/`                   |
| Finished worktrees    | `src/finished.ts`                                                                                     | `test/finished/`, `test/cli/` |
| Cleaning up           | `src/clean-up/`, `src/commands/clean-up.ts`, `src/commands/clean-up-on-screen.ts`                     | `test/clean-up/`, `test/cli/` |
| Deleting folders      | `src/worktree-folder.ts`, `src/working-folders.ts`, `src/commands/delete-folders.ts`                  | `test/folders/`, `test/cli/`  |
| All parts together    | everything else in `src/`                                                                             | `test/e2e/`                   |

Each part is tested against small fakes of the others, kept in its own test folder.

## Registry

- One JSON file at `registryFile()`. Folder mode 0700, file 0600, written to a
  temp file and renamed. Changes hold a lock that survives several processes
  writing at once and recovers when its holder died.
- The registry file is the only channel between processes. The proxy reads it;
  there is no control socket.
- A checkout is a git top level (a linked worktree is its own), or the folder
  itself outside git. A folder with its own `portmates.json` wins over both.
- Name: `name` from the config, else the main repository's folder name; linked
  worktrees add `-<worktree folder>`. Some tools give every worktree's folder the
  repository's own name (`~/.codex/worktrees/bug-123/gallery`); then the nearest
  folder above it with another name is used: `gallery-bug-123`. Made into one valid DNS label. A taken name
  gets `-2`, `-3`. `portmates` is reserved for the proxy.
- Private ports: 42000-42999, given out once and kept. Skip any that another
  checkout holds or that is in use when it is first given out.
- `portmates.json`, optional:
  `{ "name": "shop", "apps": { "web": { "port": 3000 }, "admin": { "port": 3001 } } }`.
  Without `apps` in it: one app, `web`, on the chosen port (see "The port" below), or else
  3000. A config that gains an app keeps the
  private ports already given out. Public ports are 1024-65535, unique per
  config, and outside the private range.

### Plain localhost

- `portmates use` makes one choice per public port. `plainLocalhost` in the registry has
  them as `{ "port": 3000, "name": "shop" }`, the latest last. `use shop` replaces the
  choices for the ports that shop has at that moment, and no others.
- A choice goes when its project is forgotten or no longer has that port. A port that a
  project gains later isn't chosen by itself.
- `use --none` ends all choices. With a project's name it ends the ones for that project,
  with a port the one for that port. When a project has a number as its name, the project
  is meant.
- **Versions up to 0.2.0** know only `defaultName`, one project for every port it has. It
  is still written, as the project of the latest choice, and only the registry reads it.
  - A registry from before keeps its meaning: its project gets the ports that it has.
  - An older proxy, command or open dashboard works on, and keeps `plainLocalhost` in the
    file, since it writes what it doesn't know as it was. It only acts on the latest
    choice, so with an older proxy the other ports would show the project list. That is
    why `use`, and `u` in the dashboard, first let the new proxy take its place.
  - When `defaultName` isn't the project of the latest choice, an older version changed
    it. A name then counts like `use <name>`. None ends only the choices of the project
    that the older version showed there. Choices for other projects' ports stay.
  - Going back to 0.2.0 needs nothing. The latest choice counts there, for every port of
    its project, and the others count again after the next update.

## Runner and port hook

- Sets `PORTMATES_PORTS="3000:42000,3001:42001"`, `PORT` to the main private
  port, and adds `--require <hook>` to any existing `NODE_OPTIONS` (paths with
  spaces must work).
- **The hook is a copy** in `hookDir()`, named after its content, one for each version of it. A
  project loads it in every Node process it starts, for as long as it runs, and an update takes
  the program's own files away: for a moment, or with pnpm in the end for good. If it can't be
  copied, the program's own file does.
- **Listening:** the hook turns every way of calling `listen` on a public port
  into the private port on 127.0.0.1. A server that asks for its private port
  directly (through `PORT` or `{3000}`) also ends up on 127.0.0.1, whatever host
  it names, because that is where windows and the proxy look. Other ports are
  untouched.
- **Reported address:** a moved server's `address()` gives the public port it
  asked for, so the address a dev server prints is one that sign-ins work on. A
  server that asked for its private port gets the private one.
- **Connecting:** a connection from the project's own processes to `localhost`,
  `127.0.0.1` or `::1` on a public or private port goes to the private port on
  127.0.0.1, so a server
  calling itself reaches itself. Unix sockets and other hosts are untouched.
- `{3000}` in the command becomes that private port, for servers that aren't
  Node (`wrangler dev --port {3000}`). A port in braces that the project doesn't have is left as
  it is, and explained: see "A project on another port than expected".
- Records the run in the registry, clears it at the end, passes signals on, and
  leaves no child processes behind. Refuses a second run of the same checkout,
  and refuses to start when something else already answers on a private port,
  naming that process. Otherwise the wrong app would look ready.
- **When the command ends**, in whatever way, what it had started ends too: SIGTERM
  first, SIGKILL after 2 seconds. A killed command can't do that itself, and its
  children may have process groups of their own. So the run remembers what is below its
  commands, by process number and start time: often at first, whenever a port begins to
  answer, and then every 30 seconds. A daemon that moves away while the command goes on
  left on purpose, and is forgotten.
- **A command that launched the server and ended** by itself, not by a signal, nor with an error
  while something was on the project's own port (that is a crash): right before anything is
  ended, the run looks what its processes listen on, extras and known backends aside. Those that
  carry its `PORTMATES_RUN` but moved away count too; one that has just started gets up to 3 seconds to
  open its port. If any listens where an app could be, the output names the program and the port,
  says whether it ended with the run or goes on and how to stop it, and what to do: start the
  command that keeps running, after `portmates setup --port` if the port isn't the project's.
  That is one line, because a failed `start --wait` quotes only the last three. It says what was
  listening, not that this was the server: nobody can tell.
- **After a crash or a kill** (an end with an error that nobody asked for), what had
  started since the last look ends too. It is found by `PORTMATES_RUN` in its
  environment, which is different for every run. After a normal stop such a late daemon
  stays. The CLI removes that variable from its own environment, so that what it starts
  from inside a project isn't part of that project. Another project that a command
  started in the background is never ended with it, even while it is below it.
- **When `portmates run` itself was killed or crashed**, its record stays in the registry
  and its programs go on (`src/leftovers.ts`). The proxy ends them within seconds, or else
  the next start does: SIGTERM, then SIGKILL after 2 seconds. Only when the run's process
  is certainly gone, by number and start time. Only programs with that run's
  `PORTMATES_RUN` in their environment, or shells between them, since macOS hides theirs.
  And only what lost its parent and is still in the run's process group
  (`PORTMATES_GROUP`), or holds the project's private port, with all that is below it: an
  editor that the project opened has these variables too. What isn't certain stays, and
  the start then says what holds the port.
  The project's output says that it happened, or the proxy's log for a run in a terminal.
- **Messages**, on stderr. In a terminal, `bun --filter` redraws its output in
  place and wipes as many lines above the cursor as it drew before, ours included.
  Portmates never moves the cursor or puts a terminal of its own in between, so
  what matters is said where nothing can wipe it:
  - Before the command starts: the `open` command, and any public port that
    another program holds, naming it. Finding that out delays the start by at most
    3 seconds (usually a fraction of one), and only when something other than the
    proxy answers there. If its name takes too long, the message goes out without.
  - While it runs: each named address, once the private port answers and the proxy
    has the public port. A public port that another program holds after all (the
    proxy gets 2 seconds). A server that listens on the public port itself, with
    an explanation of `{3000}`.
  - After it ended: the warnings from while it ran, once more, only in a terminal.
    Nothing is repeated when there were none.
    `run` does the same with its own message that the proxy didn't start.

## Project window

- Chrome, or a browser based on it, with `--user-data-dir` set to `profileDir(name)` (0700) and
  `--host-resolver-rules` mapping `localhost:<public>` to `127.0.0.1:<private>`
  for every port of the checkout. Never a remote debugging port.
- Opening again while it is open adds a tab. If the ports changed since it was
  launched, say that the browser must be quit with Cmd+Q first (closing the window
  leaves it running), since it only reads the mapping at launch.
- Which browser: `PORTMATES_CHROME` (an .app, or a program), else the first one in an
  Applications folder of Google Chrome, Edge, Brave, Vivaldi, Chromium, Chrome Beta,
  Dev, Canary and for Testing. One function does this for windows and for `doctor`.
- A profile only ever opens in the browser that made it. Another one loses its
  sign-ins for good: measured with Chrome and Chrome for Testing. The app's path is
  kept in `Portmates Browser` in the profile, and compared by the app's name, so the
  app may move. A used profile without that file is Google Chrome's. If the browser
  is gone, or `PORTMATES_CHROME` names another, `open` refuses and says how to go
  on. A profile that no browser has used yet belongs to none.
- Arc and Opera are left out: nothing shows that they take both switches on a Mac.
  Firefox and Safari have no such switches.
- The browser shows an "unsupported flag" bar in the first tab after each launch. That
  is accepted: the alternative is a second proxy that must stay up for as
  long as the window is open.

## Proxy

- Listens on 127.0.0.1 and ::1 only. Follows the registry. `proxy.lock` in the home folder
  makes sure there is one, and holds its pid, ports and build. Exits after a few minutes with
  nothing running, unless it waits (see "Which ports").
- `portmates.localhost:<port>/health` identifies it, for `isOurProxy`.
- **Host:** must be exactly `<name>.localhost:<port>`, `localhost:<port>`,
  `127.0.0.1:<port>` or `[::1]:<port>`. Anything else gets 421. Rewriting Host
  bypasses the app's own check, so this one has to hold, for WebSockets too.
- **Named requests:** Host becomes `localhost:<port>`. `Origin` and `Referer` are
  translated only when they are this same project's own address. A redirect to
  `http://localhost:<port>` goes back to the named address. Bodies stream both
  ways; WebSockets pass through; hop-by-hop headers are dropped.
- It closes its own unused connections to a project after 10 seconds. A server that
  never closes them itself would otherwise look used for good.
- **Learning callbacks:** a redirect, or a JSON reply up to 64 KB, containing a
  URL with both `state` and a `redirect_uri` on `localhost:<public port>` ties
  that `state` to the project. In memory only, used once, gone after 10 minutes,
  at most 1000 kept.
- **Callback arriving at plain localhost** (`state` plus `code` or `error`):
  known state, 307 to the project's named address with path and query intact.
  Unknown state, a page asking which running project it belongs to, even when a
  default is set. Everything shown is escaped.
- **Sign-ins started at plain localhost** come back to plain localhost, where their
  cookies are.
- **Other requests to plain localhost:** the project that was chosen for this port, if
  there is one and it runs, unchanged and without redirects; otherwise the list of projects.
- The pages send no-store, no-referrer and a strict Content-Security-Policy, and have no scripts.
  Only the page with the start button sends `same-origin` as its Referrer-Policy, because browsers
  send `Origin: null` with a form from a page with no-referrer.

### Which ports

- **While any project runs:** the public ports of all known checkouts whose folder is there. So
  a stopped project's address answers, and it can be started there.
- **While none runs, it waits** with these ports, and doesn't end, when the checkout that ended
  last was stopped for not being used, or was being started from its page, also in vain.
- **Otherwise they are given back.** A stop by a person, of one project or of all, notes
  `portsReleasedAt` in the registry, and only what ended after that can make the proxy wait.
  `portmates stop`, with or without `--all`, notes it as well when nothing runs any more but
  the proxy has ports, and says so. That way it needs no channel to the proxy.
- **A port that another program holds** is left to it, and the other ports still work. For a
  running project it is tried again every 5 seconds, and the log says that it is taken. When only
  stopped projects would have it, it is tried once a minute and nothing is logged. When one of
  them starts, it is tried at once. `doctor` has a note about it, which is no problem and
  leaves its exit code 0. It also has one about ports that the proxy keeps for stopped projects.
- After a restart of the Mac nothing starts the proxy until a project starts.

### Starting from the page

- `src/proxy/start-pages.ts` has the pages, `starts.ts` what a press does, and `tokens.ts` and
  `environment.ts` what these two need.
- **A stopped project's page** says why it isn't running, the command and the folder, all from
  the registry and `planStart` (`src/commands/start.ts`), which `portmates start` uses too. A
  guessed command is asked about, as in the dashboard. A folder that is gone, an unknown
  command, missing dependencies and a wrong port each get a page that says what to do, without
  a button. Where a person chose that worktrees install their packages, there is a button, and the
  page names the install command too. The proxy never asks for an install of its own.
- **The button** is a form that posts to `/.portmates/start` at the project's own address. The
  proxy answers everything at that path itself, whether the project runs or not, and passes
  nothing of it on. A GET there leads to `/`. WebSockets get 400.
- **It starts something only when all of this holds**, and nothing else ever does:
  - `Origin` is exactly the project's own address. `Sec-Fetch-Site` and `Sec-Fetch-Mode`, when
    sent, are `same-origin` and `navigate`.
  - The connection belongs to the user whose proxy this is. The kernel's list of TCP connections
    has the user of each end (`Socket.uid` in `src/idle/connections.ts`). Every program can send
    any header, and other users can reach the port too. When it can't be told, it is refused.
  - The token in the form was made by this proxy for this project, folder, port, command and
    install command,
    less than an hour ago, and wasn't used yet. A token is signed with a key that is only in
    memory. So nothing has to be kept for one that is only given out, and asking for many
    pages can't push others out. With a token that is too old, the page comes again with a new one.
- **Other users of this Mac** see neither the command nor the folder, which the registry keeps from
  them too. They get a short page without a button.
- **Only what a person looks at gets a button and a token:** a GET or POST that is for a whole
  page, as `Sec-Fetch-Dest` says. Images, scripts, frames, HEAD and WebSockets get a
  short 503 page with a link.
- **After a press** the browser is sent (303) to the path that was asked for, always written
  after the project's own origin. Until the project answers, that shows a page that tries
  again every 2 seconds, and then the proxy just passes the request on. A press for a project that
  runs by then gets a page that goes on by itself: Chrome holds redirects after a form to the
  page's `form-action`, which would stop a project's own redirect to a sign-in.
- The path can hold codes. It is in the page's form and in the address bar, and nowhere else. The
  page that waits shows it without what comes after `?`.
- **Starting** is `startInBackground`, with the environment of a new terminal: the proxy's own has
  the `PATH` of whoever started it, perhaps the login item. So it starts the person's shell
  (`-l -i`, in the project's folder), as the login item does, and reads what `env` says between two
  marks. After 30 seconds without an answer, its own has to do. When the command's program
  isn't on that `PATH`, the page says so and to start it in a terminal.
- **When it ends before it answers**, the page says after how long and names `portmates output`.
  It never shows the output, or an error that quotes it. What kept a run from starting is
  written to the project's output, as at login. How starts went is only in memory.

### After an update of Portmates

- When `ensureProxy` finds a proxy of an older build, the new one takes its place.
  Projects keep running. Opening the dashboard, or a command that needs no proxy, changes
  nothing. `portmates use` replaces an older one, but doesn't start one when there is none.
- **Build** (`src/proxy/build.ts`): the version, a hash of the program's files, and when the
  newest of them was written. It is read from the disk each time, because an open
  dashboard starts whatever is installed by then. Two copies of one build are the same.
- **Newer** is the later version, as semver orders them. Of the same version, it is the
  build whose files were written last, which npm and Bun do when they install. No two
  builds are both newer than each other, so two copies, such as one for each version of
  Node, never go on replacing each other's proxy. When it can't be told, or the running one
  is newer, it stays. One without a version or a hash is from before these were kept, so of
  the same version it is older.
- **Taking over** (`src/proxy/takeover.ts`): the new process loads and reads the registry
  first, while the old one still answers. Then it asks the old one to end (SIGTERM, and
  SIGKILL after 3 seconds), takes the lock and opens the ports. Right before a signal it
  checks that the pid in `proxy.lock` has that file open, still has the same start time, and
  that the lock is still held under that pid. When it can't be sure, the old proxy stays.
- Nothing answers at the projects' addresses in between: usually 10 to 40 ms, more on a busy
  Mac. Replies under way are cut off, and pages with a live connection connect again.
- **Sign-ins under way** are forgotten, as they are only in memory. The callback then gets the
  page that asks which project it belongs to, and choosing goes on with it. One that began at
  plain localhost has its cookies there, so it has to be started again. Handing them over
  would take a channel between proxies, or the disk, for something this rare.
- One that waits is replaced too, and the new one waits on. Only a start from a page that failed
  is forgotten, and then the ports are given back.
- An older proxy that is kept goes on working. `doctor` mentions it.

## Updating

- `portmates update` is the only command that leads to a connection to anything outside this Mac.
  Nothing calls it, and nothing else looks for a new version or mentions one.
- **Portmates never talks to a registry itself.** It asks the package manager, which knows the
  person's registry, its credentials and their proxy. It runs outside the current folder, whose
  `.npmrc` could name another registry.
- **Which package manager** is told from the real path of the program (`findManager`). It must be
  certain that it updates exactly this copy, or else nothing is changed and the message says what
  to run:
  - npm: `<prefix>/lib/node_modules/portmates`, where the prefix has a `node` of its own, or is the
    one that npm is set up for. Volta and mise have such folders too, with records of their own.
    The npm of that prefix is used, and `--prefix`, so that another version of Node stays as it is.
  - Bun: `<BUN_INSTALL>/install/global`. Yarn 1: `yarn/global`.
  - pnpm: a folder of its store, but only when `pnpm list --global` names it. A project's own
    copy can be in the same store.
  - A source checkout, and so a linked one, isn't in a `node_modules`.
- **Download first, then replace.** While npm downloads, the program is missing: for seconds, or a
  minute on a bad network. pnpm 10 leaves none at all when the download fails. So both download
  into their store first (`npm cache add`, `pnpm store add`), after which npm needs a few
  milliseconds. Bun and Yarn do so by themselves.
- Before anything is replaced: the version must be a later one, run on this Node, and the folder
  must be writable. A version is checked for its form, since it becomes part of a command.
- npm answers from its cache when there is no network, as if that were the latest. So it gets an
  empty one for looking.
- Afterwards the new program is started with `--version`. Only that counts, not what the package
  manager reported. After a failure the message says whether the earlier version still runs.
- **What running parts still need from the disk:** `portmates run` and the proxy have loaded all
  their code when they start, and the hook is a copy. An open dashboard starts other parts of
  Portmates from its own folder. That has the new version by then, or with pnpm still the old one.
- **The proxy:** if a project runs, or the proxy waits, `ensureProxy` of the new version's `dist/proxy/index.js` is
  called in a process of its own, because the running program has only its old code. That name has
  to stay, as an older version calls it. A failure is only a warning.
- **Agent instructions** that `portmates skill install` wrote are replaced, also when Portmates was
  up to date already. A changed file stays, and the message names it. None are installed anew.

## Dashboard, status and stopping

`docs/dashboard.md` has the screens and keys.

- **Status** (`src/status.ts`) reads, never changes anything, and doesn't register
  a folder. `doctor` and the dashboard share how they decide who holds a port, so
  they can't disagree.
  - It runs every 2 seconds while the dashboard is open, so the usual case must be
    cheap: `lsof` and `ps` are slow (0.4 s of CPU on a busy Mac) and only start for
    a port where something other than our proxy answers. A second program hidden
    behind our proxy on the same port is left to `doctor`.
  - While the same outside program goes on holding a port, its details are kept and
    only checked again now and then, so that this costs next to nothing too.
    Stopping always looks afresh.
  - ready: every private port answers on 127.0.0.1. starting: not yet, in the
    first 60 seconds. silent: not after that. installing: its packages are installed first, and
    the 60 seconds count from the end of that.
  - A program from outside is named after the project its folder belongs to, as
    the registry would name it; without one, after its command.
- **Stopping a project** sends SIGTERM to its `portmates run`, which ends what it
  started. Never a signal to its children from here. `portmates run` ignores a
  repeated SIGTERM, so stopping twice doesn't cut its cleaning up short; another
  Ctrl-C does. If it hasn't ended after 15
  seconds, that is an error saying what to do.
- **Stopping a program from outside** sends SIGTERM to that one process, never to
  its group and never SIGKILL. Right before, it checks that the pid still has the
  same start time and still listens on that port. Never Portmates itself, its
  proxy, or a process of a running project. If it hasn't ended after 5 seconds,
  that is an error giving the `kill -9` command.
- `portmates stop <name>` stops a project, for scripts. Not running is not an
  error: it says so and gives 0. When no project runs, it also gives back the ports that the
  proxy keeps (see "Which ports").
- After a port was freed, the proxy is started again if a project is running.
- **`doctor`** names projects whose folder is gone. Several are one problem with one command,
  `portmates forget --gone`. That leaves out running ones, so `doctor` says to stop those before.

### Memory and CPU

`watchStatus` adds `usage` to running projects. `src/usage.ts` measures it.

- **What counts:** the processes that stopping the project would end, as `projectProcesses` finds
  them: `portmates run` itself, the command, the extras, everything below them, and what launchd
  adopted from them in the same process group. Not a daemon that left on purpose, nor the project
  window. A project that was started from inside another one only counts for itself.
- One case is missed: what an extra started in a process group of its own, after that extra ended
  without ending it. Only the run itself remembers that.
- **Memory** is the "physical footprint", the same number that Activity Monitor and `top` show as
  Memory: what a process has for itself, also when macOS compressed it. The usual number, RSS,
  has the program and libraries that processes share in it once for each process, and leaves out
  what is compressed. So it is too high for several Node processes, and too low for a project
  that nobody used for a while.
- `ps` doesn't have the footprint, and `top` takes 2.5 s of CPU time to tell it. So `osascript`,
  which is part of macOS, asks for it with `proc_pid_rusage` from `<libproc.h>`. For a process that
  macOS doesn't tell it about, such as another user's, RSS counts. So it does for all when
  `osascript` fails or takes longer than 3 seconds.
- **CPU** is the time used between two looks, in percent of one core. A process is known by its
  number and start, so a number that is used again is a new process. One that began since the last
  look counts with all its time. What one used that ended since is lost, so many short commands
  show less than they use. After 30 seconds without a look, as when the Mac slept, it begins anew.
- **Cost:** a look every 5 seconds takes one `ps` and one `osascript`, about 80 ms of CPU time
  together, also for 30 projects with 120 processes. That is less than 2% of one core, and only
  while the dashboard is open. The second look comes sooner, because without it there is no CPU.
- **It never holds the status up:** a read starts a look when it is time, and has the numbers of
  the last one. When `ps` fails, `usage` is missing until it answers again. When it hangs, no
  second one is started, and the last numbers go after 30 seconds.
- `forget()` leaves this alone. One-off reads (`readStatus`, `list`) have no `usage`: CPU would
  take two looks some time apart.

## Starting in the background

- `startInBackground` starts `portmates run -- <command>` again, detached, in a
  session of its own, with stdin closed off. It is an ordinary run in every other
  way: same registry entry, same stopping, same checks. `PORTMATES_BACKGROUND=1`
  tells it that it is one; the project itself doesn't get to see that variable.
- It resolves when the registry holds the new process and its command, so after an install of its
  packages, unless asked to leave that (`InstallWishes`). If it ends before, the
  error has the last lines it printed. Starting one that already runs is an error.
- The environment is that of the program that asks, except for a start from a project's page (see
  "Starting from the page"). Variables typed in front of
  an earlier `portmates run` are not kept, because they often hold secrets.
- **Output** goes to `outputFile(name)`, folder 0700 and file 0600, at most about
  2 MB: the oldest part goes first, while the project runs on. It can hold
  anything the project prints, so it never leaves this Mac, is replaced at the
  next background start, and goes with `forget`. Nothing else copies it, and
  error messages quote at most its last 3 lines. A run in a terminal has none.
- **Shortening the output:** the project writes to the file itself, so what it
  writes in the instant in which the rest is cut off is lost. A line can lose its
  beginning or its end there, but pieces of different lines are never joined. The
  first line of the output can lack its beginning, and then also an extra's name.
- The file holds marks (`NEW_LINE` in `src/background.ts`), so it is only read
  through `readOutput`.
- **What is remembered:** `run` records its command and folder, and the registry
  keeps them as `lastRun`. A `portmates run` that failed before its command could
  start, for example because of a typing mistake, doesn't replace a good one.
  Entries without `lastRun`, or with one that makes no sense, are still valid.
- **Without an earlier run**, status looks in the project's `package.json`: its
  `dev` script, else `start`, through the package manager whose lock file is there
  (`bun`, `pnpm`, `yarn`, else `npm`), as `<manager> run dev`. This is a guess, so
  the dashboard asks before running it. Never anything from outside the
  project's own folder. No start when the folder is gone.
- `portmates start [name]` does the same for scripts, and says which command it
  runs and how to see the output. Already running is not an error: it says so and
  gives 0. `portmates output [name]` prints the output. Without a name, both mean
  the current folder's project.

## Worktrees

- `ensure` records `mainDir` for a linked worktree, also for one that was already
  registered. Names that were given out never change.
- **Config:** a worktree without a `portmates.json` of its own uses the one in the
  same place in the main checkout, because many people don't commit it. Without
  this a project on port 3005 would get 3000 in its worktrees, and every sign-in
  there would fail. Only read, never copied. For the same reason it follows a port chosen for
  the main checkout, until one is chosen for the worktree itself.
- **How to start** (`findStart`), the first of these that there is:
  1. what the person chose for this checkout (`setup.start`);
  2. what they chose for the main checkout's worktrees (`worktreeScript` there), see below;
  3. as it was started last (`lastRun`);
  4. as the main checkout is started, its `setup.start` or else its `lastRun`,
     with the folder translated into the worktree. A command that names the main
     checkout's folder is skipped;
  5. the package.json guess.
     4 and 5 are guesses: the dashboard asks first.
- **What was chosen for all worktrees** is the name of a script. It is looked up in the
  worktree's own package.json, and run in its folder by its package manager. Since a person
  chose it, nothing asks first. `start -- <command>` still runs exactly that, and says that the
  next start without a command won't. `start`, `resume` and the login start say so when the
  choice takes the place of what ran last.
- **A worktree without that script isn't started with anything else**, because that is what
  the choice is there to prevent. `findStart` throws then, with a message that says what to do,
  so that nobody who starts a project can miss it. `lookForStart` is for who only wants to know:
  it gives `worktreeChoice` with `isMissing`, and no `start`. So does the status.
- **Extras** come only from this checkout's own `setup`, never from the main one.
  Reason in docs/plan.md. If the main checkout has some, `setup` and the skill may
  mention it.
- **Branch:** read from the worktree's `HEAD` file, without running `git`. Missing
  when detached.
- **Gone:** the folder isn't there (ENOENT), as opposed to unreadable. Never
  forgotten without asking, since the folder may be on a disk that isn't plugged in.
- Status reads all of this every 2 seconds, for well over a hundred checkouts, so
  it must stay cheap: a few small files each, and no programs.

### Finished worktrees

`src/finished.ts` tells whether the work in a stopped worktree is done, so that its record can
go. A wrong yes costs somebody their sign-ins, so whatever can't be told is a no.

- **Finished** is a worktree of which all of this is true:
  - It doesn't run, and doesn't start at login: somebody still wants that one.
  - It was neither started nor stopped in the last 2 days. One that never ran counts from
    `registeredAt`, which `ensure` notes for new checkouts. Older entries don't have it, and
    are then never finished.
  - `git status` shows nothing changed or untracked, and no merge, rebase, cherry-pick, revert
    or bisect is under way.
  - Its last commit is in the main branch as it was last fetched: `origin/HEAD`, or else
    `origin/main` or `origin/master`, or else the local one. Or its branch was pushed, and the
    remote branch is gone.
- **Commits after the last push.** When a remote branch goes, git deletes what it knew about the
  last push along with it. So a gone branch only counts when its commits are found somewhere: one
  commit in the main branch makes exactly the same change, as after a squash merge, or all of
  them are on another branch of the remote. A branch with several commits that was rebased onto
  main, or a squash merge that was edited, isn't recognised, and is not finished.
- **Git only reads** here. No fetch and no network, `--no-optional-locks`, no pager. A folder can hold
  anything, so what its settings could run is turned off: hooks, fsmonitor and filters. One with
  submodules that are there can't be told, because git would use their settings. Everything
  about one worktree has 10 seconds together, and three are looked at side by side.
- **In the dashboard** the status never waits for it. It is asked when the dashboard opens, again
  after 10 minutes, and when the worktree's last run or branch changed. The answers of one round
  come together.
- **`forget --finished`** and `c` look at each once more right before they forget it, and say why
  one was kept. Only the record, the browser profile and the kept output go, never a branch, and a
  folder only as below.

### Deleting the folders of finished worktrees

`forget --finished --delete-folders` also deletes the folders, and keeps nothing of them. A
wrong yes loses somebody's work, so whatever can't be told keeps its folder. `lookAtFolder` in
`src/worktree-folder.ts` decides that, and only for a linked worktree in the registry.

- **A folder stays**, and its worktree is only forgotten, when:
  - A program works in it: `lsof` shows its working directory in the folder or below. When the
    working directory of a program can't be read, it counts if its command line names the folder.
    Programs of other users can't be seen without root. Neither can an editor that has the folder
    open and works from elsewhere.
  - It has a file that git ignores and that the main checkout doesn't have in the same place with the
    same content. `.env*` and `.dev.vars*` are looked for in ignored folders too, except in packages.
    Files that a tool makes again, such as `.DS_Store` and `*.tsbuildinfo`, don't count.
  - Git was told to overlook changes in one of its files (`skip-worktree`, `assume-unchanged`): it
    would delete those without a word.
  - Git has it locked, it has submodules, or another repository, worktree, registered project or
    disk is in it, at any depth.
  - Something in it can't be read or changed, or looking at it takes more than 60 seconds.
- **Ignored folders** are packages (`node_modules`, `.pnpm-store`, Yarn's), caches that a tool makes
  again (`.next`, `.turbo` and the like), or anything else, such as `.convex`. The last kind is
  named in the question, since it goes for good.
- **The size** is what the files take on the disk, without packages: pnpm and bun share those with
  their store, so deleting them frees little, and that can't be seen. A file with several names (hard
  links) only counts when all of them are in the folder. Other copies that share their space on APFS
  can't be seen either, so less may be freed than it says.
- **Links are never followed**, neither when measuring nor when deleting.
- **Right before each one goes** all of this is looked at again, after `whyKept`. One that isn't
  finished any more is neither forgotten nor deleted. One whose folder has something new to name
  keeps its folder, and so does one that the question said would keep it. While its project window
  is open nothing of it goes, since its record couldn't.
- **Git deletes it:** `git worktree remove` without `--force`, from the main checkout, with hooks,
  fsmonitor and filters turned off as above, for the worktree's own settings too. It gets
  `status.showUntrackedFiles=all`, because with `no` in somebody's settings git deletes untracked
  files without a word. It has no time limit and a process group of its own: ctrl-c would leave half
  a folder.
- **The record goes last**, once the folder is gone. When git fails, the message has what it said and
  what is left, and the worktree stays in the list. Portmates never deletes with its own code what
  git refused to.

### Cleaning up

`src/clean-up/` does this once a day where somebody chose it, and when somebody asks for it. It
goes by git's own list of worktrees, so it also finds those that Portmates never started. The parts:
`worktrees.ts` judges and `branches.ts` finds, and both only read; `kept.ts` holds what can come
back; `git.ts` is git for changes; `records.ts` has the small files; `index.ts` does the work.

- **Chosen** with `cleanUp` on a main checkout in the registry. It counts for the whole repository.
- **Goes**: a worktree whose last commit is in the main branch, or made exactly its change as after
  a squash merge; with nothing uncommitted; that nobody used for 2 days; in which no program works;
  and that `inspectFolder` in `src/worktree-folder.ts` finds nothing against. That is the same look as
  above, except that files of its own don't keep the folder: they are kept elsewhere.
  - **Used** is the latest of its last run, when it was registered, and when git's `HEAD`, `index`
    and `logs/HEAD` of that worktree changed.
  - Never one that runs, starts at login or is locked.
  - Git settings of its own (`config.worktree`), which some apps write into each worktree that they
    make, don't keep it. They are kept with it and come back.
- **Needs a person**: it has something uncommitted and rested 7 days, or commits that aren't in
  main and rested 14 days, or all that keeps it are programs that were left running. **Left
  running** means that the topmost one in the folder has process 1 as its parent: what started it
  has ended. A terminal or an agent that still runs never looks like that.
- **Stays** is everything else, and whatever can't be told.
- **Branches**: local ones that are merged or squashed into the main branch and whose reflog has
  nothing newer than 2 days. Never the main branch, `main` or `master`, or one that is checked out.
  Comparing them has 2 minutes. What is left over waits for the next day.
- **The fetch**, only in the daily one, `clean-up run` and `done`: `git fetch --prune origin` with a
  minute of time. It gets the person's keys and credential helpers, but nothing can ask for a
  password. Without an answer it goes by what was fetched last, and says so.
- **The order for one worktree:** judge it again; copy the files that git ignores and no tool makes
  again into `clean-up/kept/<id>/files` (0700, clones on APFS); hold its commit with
  `refs/portmates/kept/<id>`; write `item.json`; look once more who works there; `git worktree remove`
  without `--force`; forget the project; `git branch -D`, which is needed after a squash merge and
  safe because the commit was just compared and is held. When git refuses, everything is put back.
- **Restoring** makes the branch again with what it followed, adds the worktree at the same place and
  commit, and copies the files back. When something is in its place, it says so and changes nothing.
  A branch that moved on isn't touched: the worktree then comes back without one.
- **After 7 days** what was kept is deleted, by the next clean-up or the next `portmates` that reads
  it. The refs go too, and git tidies away the commits in its own time.
- **One at a time**: `clean-up/lock`, held with the same kind of lock as the registry.
- **`done`** notes the commit in `clean-up/marks`. It counts for the next clean-up in place of the
  2 days, as long as the worktree is still at that commit. It never deletes, since whoever says it
  works in that folder.
- **The daily item** is a LaunchAgent like the one for logins, made by the same code:
  `com.portmates.clean-up`, which runs the script `portmates-clean-up`. It has
  `StartCalendarInterval` for 9:00, which macOS makes up for after sleep, and `RunAtLoad` for a Mac
  that was off. `clean-up/last-day` keeps that to one run a day. Unlike the login item it is loaded
  right away. It goes once nobody has clean-up on and nothing is kept.
- **In the dashboard** the status only reads the small files. The look at what would go
  begins with the question, and stops with it. `y` hands over exactly the folders, and the
  branches with their commits, that were shown.

## Setup and extras

- **For the worktrees:** `portmates setup --worktrees <script>`, or `w` in the dashboard's setup,
  keeps `worktreeScript` for the main checkout, `setWorktreeScript` in the registry. It is one
  script of the main checkout's package.json. In a worktree it is refused, saying where to run it,
  and outside git too.
  - It isn't part of `setup`: `--start`, `--with` and `--none` leave it alone, as they do the
    port, and `setup` shows that it is still there. Only `--worktrees none` takes it back.
  - An older Portmates writes `setup` anew when something is chosen, but keeps a field of the
    checkout that it doesn't know. So nothing is lost there, though it doesn't count.
  - When the main checkout no longer has the script, the choice stays, and `setup` and the
    dashboard say so. Worktrees that have it start with it.
- `setup` is kept in the registry, not in the project's files: it is one person's
  choice, and Portmates doesn't write into repositories.
- What can be chosen is the scripts in the package.json of the checkout's folder
  (`readScripts` in `src/status.ts`: name and text), started through the package
  manager as in the guess. A script is one of: the main command, an extra, or
  neither. Choosing is what a person confirms, so a chosen command isn't a guess.
- `setSetup` with neither a start nor extras removes the entry. It leaves the port alone.
- **Only in the background.** `portmates run -- <command>` in a terminal runs
  exactly that command. `startInBackground` hands the extras to its run in
  `PORTMATES_EXTRAS`, which the project doesn't get to see.
- **Running them:** started with the main command, in the checkout's folder, with
  the port hook, but without `PORT`, which belongs to the main one. Their stdin
  stays open and empty, as for the main one.
- **Output:** the main command writes as before. Each whole line of an extra gets
  `<name> │ ` in front. An extra's lines are never mixed with others. When the main
  command writes a line in several pieces, whole lines of an extra can come in
  between, and the rest of its own line then follows on a new one.
- **Ending:** when the main command ends, for whatever reason, the extras are
  stopped too, and only then is the run over. An extra that ends doesn't end the
  project: the output says so, and `run.extras` has its state. One that can't be
  started at all counts as failed. The run's `failed` is about the main command.
- Stopping leaves no process behind, extras and what they started included.
- `run.extras` lists all extras from the moment the run is recorded with `start`.

### The port

- `portmates setup --port <port>` keeps `chosenPort` for the checkout, `setPort` in the registry.
  `--port none` removes it. It isn't part of `setup`: what starts and the port are chosen, shown
  and taken back separately, so `--none` doesn't move a project to another port by surprise.
- **What counts** (`portsOf`), the first of these that there is:
  1. a `portmates.json` that has `apps`, the main checkout's for a worktree too;
  2. what was chosen for this checkout;
  3. what was chosen for the main checkout;
  4. 3000.
- The file goes first, because it can name several ports, and because whoever finds it in the
  project expects it to count. `setup --port` is then refused, naming the file, rather than kept
  without effect. An earlier choice stays, and `setup` says that it doesn't count.
- Worktrees follow it as they follow the start command. Extras are the exception, not this: a
  port sends nothing to a backend, and a sign-in callback is the same in all worktrees.
- One port only. Several need names, and their order says which is the main one: that is what
  the file is for, and the message says so.
- A stopped project has its new port at once, a running one at its next run. The private port
  stays. When the known command has another port in braces, `setup` gives the one to use.
- A port that other projects have as well is fine, and `setup` says that.
- It works for a folder that isn't registered yet, and registers it.

## Stopping all, and resuming

- Whoever stops a project through Portmates calls `noteStop` first: `"one"`, or
  `"all"` when everything is stopped together.
- The runner reports `interrupted` when a signal ended the run that isn't Ctrl-C.
  At the end of a run the registry sets `lastRun.resume` when `run.stop` is
  `"all"`, or when it was interrupted and nobody noted a stop. `failed` runs and
  ones that a person stopped alone don't get it.
- A run that is still recorded although its process is gone was cut off, by a
  power cut for example. It counts as interrupted.
- **What resumes:** those checkouts, last used within 7 days, whose folder is
  there. Background or not: they all start in the background. Status lists them
  in `resume` only while nothing runs, which is when somebody comes back.
  `portmates resume` starts the ones that don't run, at any time.
- It starts exactly what ran, extras included (`lastRun`), so without asking. Only in a
  worktree for which something counts that was chosen for all of them, it starts that instead, or
  nothing when the script is missing (`findStartAgain`): what ran may be what the choice is there
  to prevent. One that fails doesn't keep the others from starting. The exit code is then 1.
- Starting a project in any way takes it off the list.

## Restarting

- `portmates restart` and `R` in the dashboard both call `restartProject`
  (`src/commands/restart.ts`). It repeats `run.start`, which is what the run itself used, and
  never what a plain start would pick now. A project that doesn't run is only started, by
  `portmates start`, and the output says so.
- **In the background**, the process that was asked does it: it stops the run and starts another,
  which gets its environment, as with any start. **In a terminal**, the `portmates run` there does it
  itself, in a loop (`src/commands/run.ts`). It is asked with SIGUSR2, but only when its run says
  `canRestart`: an older version would die of that signal, so then nothing is changed. Before the
  next run it puts the terminal's settings back.
- **What the registry keeps:** `restart` on the checkout, with an `id`, since when (`at`), who does
  it (`pid`), the `start` to repeat, and whether that is in the background. It is written in one
  step, which fails when there is one already, so only one can restart a project at a time. The
  new run is recorded with the same `id`. It stays until another run, as it also says what the
  last restart came to.
- **Whether it still restarts** is never stored, but worked out (`restartingSince`): until the
  new run is recorded, only while the process that does it is alive, and never for more than 60
  seconds. So a restart that was cut off is over at once. Its project is then stopped, and
  `portmates resume` offers it. Status and the proxy call it restarting until it answers.
- **Before anything is stopped**, it is looked at whether it could be started again: the folder,
  the port in braces and a worktree's packages. If not, the project goes on as it is.
- **In a worktree that installs its packages**, a restart does that too, when they are gone or the
  lockfile changed. It then counts as installing instead of restarting, for the dashboard, `list` and
  the page at its address. That can take longer than the 60 seconds, after which it is a start like
  any other. While it installs it can be stopped, but not restarted.
- **Others in between:** a person's stop removes `restart`. A run with an `id` that isn't there any
  more is refused, so the project stays stopped. The same when somebody started it meanwhile.
  `start` says that it restarts, and `forget` refuses, also with the folder.
- **It isn't a stop:** it calls no `noteStop`, so the ports aren't given back, and it means nothing for
  `resume`, unused projects or finished worktrees. What was chosen for the project stays.
- **When it doesn't come back**, that is a run that failed, as after a start. When the new run
  couldn't even begin, `restart.refused` says so.
- **At its address** (`src/proxy/restarts.ts`), the named one and plain localhost when that goes to
  it. A project window leads straight to the project's own port, so nothing can wait there: a page
  opened in that moment shows the browser's own error, and has to be loaded again.
  - A page that is opened (`Sec-Fetch-Mode` and `Sec-Fetch-Dest`, or `Accept` when a browser sends
    neither) gets a page that says so. It tries again every 2 seconds, like the one after a press.
  - Every other request waits until the project answers, for at most 10 seconds, and then gets
    a short 503 with `Retry-After`. Up to 100 wait at a time, for all projects together; more get
    the 503 at once.
  - The body of a waiting request isn't read, beyond what Node's own buffers hold, and nothing of
    it is logged or stored. A client that hangs up is let go. One exception: a short form sent to
    plain localhost from another site can be a sign-in's callback, and is read to find its
    project, as always.
  - WebSockets are refused with the same 503. Dev servers' pages try again by themselves.
  - The proxy only reads the registry and tries the port, so no request can start a restart or
    make it longer. A request with a body that arrives right as the server ends, before the proxy
    knows about the restart, gets the 503 too: part of it may have been sent already.

## Starting at login

- `portmates autostart on [name]` sets `autostart` on the checkout, and `off` removes it. `on`
  refuses a project whose start would be a guess, or whose folder is gone. It then also says
  what `doctor` would say about the login item. A marked project is never stopped for being unused,
  as with `keepOn`: `staysOn` in `src/types.ts` is where that is decided.
- **The login item** (`src/login-item.ts`) is one LaunchAgent,
  `~/Library/LaunchAgents/com.portmates.login.plist`, there only while a project is marked.
  `off` and `forget` remove it with the last one. It has `RunAtLoad` and no `KeepAlive`, so it runs
  once per login. Portmates only writes and deletes the file, and never loads it: macOS does
  that at the next login. `ProcessType` is Interactive, since macOS would otherwise slow down
  the projects too.
- It runs the script `portmates-login` in Portmates' folder. System Settings shows that name.
- **Environment:** a login has no variables of a terminal, such as the PATH with bun. So the script
  starts the person's shell as a terminal does (`-l -i`, from `SHELL` or else the user's record)
  and goes on inside it. What that shell prints is dropped. When it ends early, or takes longer
  than 30 seconds, the script goes on without it, and says so in the log.
- **Finding Portmates:** first `portmates` on that shell's PATH, which is the one that a terminal
  would use, so updates and other versions of Node don't matter. If there is none, or it doesn't
  run with its Node or is too old for this, then the Node and Portmates that made the login item:
  their places are in the script, and nothing else from the environment. That Node's folder
  then goes at the end of PATH. If those are gone too, the log says so and nothing starts.
- It ends with `portmates autostart run`, which starts all marked projects that don't run, side by
  side, each as `portmates start <name>` would without `--wait`, and the proxy.
  - **Already running**, or started by somebody at that moment: left alone, and no error.
  - **One that can't be started**, without packages in a worktree for example: recorded as a run in
    the background that failed, with the reason as its output. So the dashboard, `list --json` and
    `output` show it like others. One whose folder is gone, or that lacks the script
    chosen for worktrees, only gets the output, since the dashboard shows that already.
    It isn't unmarked: the disk may be connected next time.
  - One that begins and then fails is an ordinary failed run.
- **With `resume`:** a marked project that starts at login is taken off its list, like any that is
  started. The others stay there for the command. The dashboard offers them while nothing runs but
  projects that start at login. The status has them only while nothing runs at all, so the
  dashboard's command looks for them itself then, at most once a minute while nothing changes.
- **Idle:** these projects stay on when nobody uses them (`staysOn`). `on` says so.
- **In the dashboard**, `l` does what `on` and `off` do, through the same functions. Whether the
  login item is turned off in macOS comes from its `problems`, asked at most once a minute, and
  only while a project is marked. If that can't be found out, the rest is shown without it.
- **`login.log`** in Portmates' folder has what the last login start said (0600, replaced each
  time). It ends with "Finished." when Portmates did its part.
- **`doctor`** looks at this only while a project is marked: whether the item is there, and is
  what this version would write; whether it is turned off (`launchctl print-disabled`); whether it
  ran since the Mac was restarted; and whether the last run finished. When all that is in order,
  it runs the script with `check`, in a session of its own and with an environment as at login. That
  goes the whole way through the shell to Portmates, and starts nothing.
- With another `PORTMATES_HOME`, an item that is there for a different one is never replaced or
  removed.

## For scripts and agents

- `start --wait` resolves when every port answers (`ready`), and prints one line
  per app: `<name> is ready at http://<name>.localhost:3000`. If it ends first, or
  after 120 seconds (`--timeout <seconds>`), the exit code is 1 and the message has
  its last lines of output. A timeout doesn't stop it. When it already runs, it
  only waits.
- **Only our proxy leads to it.** That line is printed only for a port that our proxy
  has: anything else that answers there would be taken for the project. For the others,
  stderr says who has the port, how to stop that, and that `portmates open <name>` still
  works. The same when the proxy didn't start; one that has ended is started again. The
  exit code is then 1, and the project isn't stopped. The proxy gets 10 seconds to open a
  port that is free, because it tries one that was taken again only after 5.
- `list --json`: `{ "version": 1, "idleHours": 4, "projects": [ … ] }`, with 0 for never
  stopping unused projects. Each project has `name`, `state`
  (as in ProjectState), `dir`, `branch`, `gone`, `worktreeOf` (the main checkout's
  registered name, or null), `apps` (`app`, `port`, `url`, `privatePort`, and
  `plainLocalhost`: whether `portmates use` chose it for that port),
  `background`, `extras`, `start` (`command` as typed, `guessed`, `extras`, and `from`: "setup" for a
  choice for this folder, "worktrees" for one for all worktrees, "last", "main" or "package"),
  `missingScript` (the script chosen for all worktrees that this one doesn't have; `start` is null
  then, and nothing starts without a command), `worktreeScript` (on a main checkout, what was
  chosen for its worktrees), `installInWorktrees` (on a main checkout, whether those install their
  packages when they start), `cleanUp` (on a main checkout, whether its finished worktrees and merged
  branches are cleaned up), `elsewhere` (the
  ports it answers on instead of its own), `keepOn` (never stopped for being unused),
  `autostart` (starts at login), `idleStopped` (its last run was stopped for being unused),
  `restarting` (it was stopped to start again, and doesn't answer yet; `state` is `starting` then) and
  `finished` (a worktree whose work is done; null when it isn't one, its folder is gone or git can't
  tell). Values that don't apply are null, never left out. Fields may be added, not changed.
- `portmates skill` prints `skill/SKILL.md`. `portmates skill install` writes it to
  where Claude Code and Codex look for a person's skills. It says where, asks
  first unless `--yes`, and replaces only a file that Portmates wrote.

## A project on another port than expected

- Portmates takes 3000 for granted until a `portmates.json` or `setup --port` says otherwise. When
  a project listens somewhere else, it says so within about 10 seconds, not after 120.
- **A port in braces that the project doesn't have** (`explainStrangePorts`): `portmates start`
  doesn't start such a command, whether it was given or remembered, and registers nothing. The
  program would get the braces themselves as its port, so waiting for it can't succeed. The
  message has the `portmates setup --port` that puts it right; with several ports, the
  `portmates.json`. Only braces that can hardly mean anything else count, so not `x{1000}` or
  `${3000}`. `portmates run`, `resume` and the dashboard start it and only say the same first,
  so `run` is the way around it.
- **Runner:** while one of the project's ports doesn't answer, it looks now and then
  at what its main command's processes listen on. A port counts when it answers "/"
  with a page, a redirect or a browser login, and is none of the project's public or
  private ports. Things that aren't the app must not count: a local backend and its
  dashboard, an API, Vite's WebSocket port, the Node inspector, a port that `wrangler`
  opens for itself. While another program, or a script of the project that started the
  server, may still start the app, it waits 90 seconds. When in doubt, nothing is said:
  a slow start is no wrong port. So a server whose "/" shows no page isn't found.
- It then says which port that is, and gives the `portmates setup <name> --port <port>` that puts
  it right. For a worktree that is about the main checkout, if that is registered and the worktree
  has no choice of its own. Where a `portmates.json` counts, or there are several apps, it gives
  that file instead, complete, keeping the name and the other apps of the one that is there. If
  the port was set since the start, it only says that a new start is needed. It notes the ports in
  `run.elsewhere`, and an empty list once every port answers after all.
- Vite and Astro take the next port when theirs is in use, and Portmates holds the ports of all
  projects. So when the port found comes right after 5173, 4173 or 4321, and other projects have
  that one and all in between, the advice is about the usual port (`wrongPort.usual`), which they
  can share. If the project was already expected there, it means the port that it is on.
- **`start --wait`** ends at once with code 1 and the same explanation. As with a
  timeout, the project isn't stopped, and the message says how to.
- The status has the same in parts (`wrongPort`). With `choose`, the dashboard offers to set the
  port, and else shows the file. After the question it looks for missing dependencies, sets the
  port, stops the project and starts it as that run was started, with the new port in place of
  the old one in braces. One in a terminal isn't stopped. When a step fails, the port stays set
  and the message says what became of the project.
- Portmates never writes the file itself.

## Started outside Portmates

- The holder of a port has `project` when its folder belongs to a registered project.
- The dashboard offers to move it with `m`: after asking, it stops that program, with the
  same checks as always, and starts the project through Portmates. If it can't be stopped,
  nothing is started. Without a known way to start it, nothing is offered. What would keep
  the project from being started, missing dependencies, is looked for before the stop.
- `portmates start` of a project whose own folder also has such a program on its port
  says so, with the command that stops it. It doesn't stop it.

## Dependencies that aren't installed

- A worktree inside the main checkout without a `node_modules` of its own silently
  gets the main checkout's packages. So before a start (`missingDependencies`,
  `src/dependencies.ts`) Portmates looks whether the
  checkout has a lockfile and dependencies, but no `node_modules` in its top folder.
  Yarn's Plug'n'Play (`.pnp.cjs`) has none on purpose.
- **In a linked worktree**, `start`, `resume` and the dashboard refuse, and give the
  install command for its lockfile, one that leaves the lockfile as it is. Unless a person chose
  that Portmates runs it, see below.
- **Elsewhere, and for `portmates run`**, it is only a warning: there the project
  fails by itself, or a person is looking at it.
- No programs are started to find this out.

### Installing them in worktrees

`src/install.ts` tells whether something has to be installed, and has the words for it.
`src/installer.ts` does it.

- **The choice** is `installInWorktrees` on the main checkout: `portmates setup
  --install-in-worktrees on`, or `i` in the dashboard's setup. It is kept apart from `setup`, as
  `worktreeScript` is, and for the same reason. In a worktree it is refused, saying where to run
  it, and outside git too. The dashboard can also say yes for one start (`PORTMATES_INSTALL`).
- **The run does it**, before its command: `portmates run` itself, in the background or not. So
  every way to start a project has it, a second start finds a run and does nothing, and stopping
  it is the ordinary stop. When two projects share one folder of packages, the second waits.
- **When:** the worktree has none; Portmates began there and didn't finish; or the lockfile isn't
  the one that Portmates installed from. `installed` in the registry has the folder, the
  lockfile's SHA-256, and what `node_modules` was then. If somebody installed there since,
  that is no longer so, and Portmates leaves it alone.
- **With what:** the command for its lockfile, in the folder that has it. It gets no `PORT`, no port
  hook and none of Portmates' own variables, except the marker by which leftovers are found, and
  in the background no stdin, so a question ends it. What it prints goes where the project's
  output goes, and only its last 3 lines into an error.
- **`run.install`** has the command, the folder, when it began and what starts afterwards, and
  `endedAt` once that may begin. `run.start` is only there after that.
- **Unfinished until the end:** `installed` is written without a hash before the install begins.
  So one that failed, was stopped or was killed is known at the next start, which removes that
  `node_modules` first: Bun takes half a package for a whole one. An install that failed because
  of the lockfile, and changed nothing in packages that were whole, leaves them as they were.
- **When it fails** the project isn't started, the exit code is 1, and the run counts as failed.
  Stopping ends the install and everything it started, and the project doesn't start.
- **Limits:** 15 minutes for the install. The 120 seconds of `start --wait` count from its end. A
  project isn't stopped for being unused while it installs.
- The dashboard and the page don't wait for it: they show `Installing`, and it goes on when the
  dashboard is closed.
- `forget` drops the record, so half an install in a forgotten worktree isn't recognised later.

## Stopping what nobody uses

- A background run that nobody used for `idleHours` (4 unless changed) is stopped,
  extras included, as if somebody had stopped it, with `run.stop` "idle". It then has
  `lastRun.idle`, never `failed` or `resume`, and starts again like any stopped one.
  Runs in a terminal are never stopped.
- **Used** means: something outside the project's own processes connects to one of its
  private ports, or has such a connection open. That covers the proxy, project windows,
  `curl` and agents' browsers, and an open page with a live connection. Portmates' own
  checks whether a port answers don't count, or nothing would ever be idle.
- Starting counts as use. So does output of an extra, since somebody works on what it
  watches.
- **Who does what:** the background proxy watches (`watchIdle`), because there is one for
  all projects. It stops a project with `stopProject(checkout, "idle")`. The runner notes
  `usedAt` for output of an extra, and says why at the end. The registry is all that they
  share: a `usedAt` that the proxy didn't write itself counts as use.
- **How:** every 20 seconds, one look at the kernel's list of TCP connections (`sysctl`).
  It keeps a closed one for 30 seconds, with the process and the bytes sent, so a single
  `curl` is seen, whatever the server is written in. A connection on which the client sent
  nothing is a check. So Portmates never sends anything when it checks a private port.
- **When it can't tell, it counts as used:** stopping something in use is much worse than
  leaving something on. The count starts again when the proxy starts, the Mac slept, there
  was no look for 30 seconds, or one failed or took longer than 10. A project that listens
  on none of its private ports, or that has `run.elsewhere`, isn't stopped.
- Requests only ever count as use. No request can cause a stop or bring one closer.
- The proxy keeps the ports after the last project was stopped this way (see "Which ports").
- Right before stopping, the registry is read again and the connections are looked at once
  more.
- Without a proxy nothing is stopped. That a public port is taken doesn't matter.
- **Since when** a project is unused, the proxy writes to `proxy.lock` (`unused`, by name)
  once that is an hour, or half of `idleHours` when that is less. The dashboard shows it.
  Only the proxy's own count is right: a guess from `usedAt` would be too early after the
  Mac slept. A proxy without `unused` doesn't tell, and one without `version` stops nothing.
- `lastRun.idleHours` keeps after how long it was stopped, since the setting can change.
- `run.usedAt` is written every few minutes at most, and only for runs that are watched.
- It must cost next to nothing: about 0.1% of one core for 30 projects together.
- `portmates idle` shows the setting; `portmates idle <hours>` changes it and
  `portmates idle off` ends it, for all; `portmates idle keep [name]` and
  `portmates idle allow [name]` are for one project. Changes count for running
  projects too, within a few minutes. `i` in the dashboard is `keep` and `allow`.
- The output's last line says that and why it was stopped, and how to start it again.
