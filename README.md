# Portmates

**Run all your web projects at once, each on `localhost:3000`, with sign-ins that still work.**

```sh
cd ~/code/shop && portmates start --wait -- npm run dev
cd ~/code/blog && portmates start --wait -- npm run dev
```

```text
shop is ready at http://shop.localhost:3000
blog is ready at http://blog.localhost:3000
```

Most web projects expect to be at `http://localhost:3000`, and only one program can have that
port. So you run one project at a time, or you move the others to 3001 and 3002. Then sign-ins
break, because Google, GitHub and your auth library only accept the address you registered
with them.

With Portmates, each project keeps believing it is at its usual address. You change no callback
addresses, no `SITE_URL` and no code.

It is a command line tool for macOS, for people who

- work on several web projects, or on several git worktrees of one
- let coding agents work in worktrees, each with a dev server of its own
- are tired of "port 3000 is already in use"

To try it: [install it](#install), then start [the first project](#the-first-project). To get rid
of it again: [uninstall](#uninstall). It changes nothing in your projects.

## Install

You need:

- a Mac
- Node 22.18 or newer. The tests have passed on Node 22.18, 24 and 26. Your projects may
  use another version: the part that runs inside them works in Node 18 and newer
- Any package manager for your projects. Tried with Bun, npm, pnpm 10 and 12, Yarn 1, and Yarn 4
  with and without `node_modules`
- Google Chrome, or a browser based on it such as Microsoft Edge or Brave, for project
  windows. Everything else works without one

```sh
npm install -g portmates
```

With nvm, a global package belongs to one version of Node. After you switch to another,
install Portmates there too.

To update, run `portmates update`. It uses the package manager that you installed Portmates
with, whether that is npm, Bun, pnpm or Yarn 1, and says what changed. `portmates update --check`
only looks. If you have 0.2.0 or older, run `npm install -g portmates@latest` once instead.

Projects that run keep running. The new version's proxy takes the place of the old one, and named
addresses are gone for a moment. If you were just signing in somewhere, Portmates may ask which
project that was for, or you may have to start the sign-in again. A dashboard that is open stays
the old version until you open it again.

## The first project

```sh
cd ~/code/shop
portmates start --wait -- npm run dev
portmates open
```

The second line starts your usual dev command in the background and says where the project
is:

```text
shop is ready at http://shop.localhost:3000
```

The third opens a browser window in which `http://localhost:3000` is this project. Do the
same in the next project's folder, and both run.

Portmates remembers the command, so from then on `portmates start` is enough. If you
rather have the project in your terminal, with Ctrl-C to stop it, use
`portmates run -- npm run dev`.

## The dashboard

`portmates` without a command shows all your projects. Start, open and stop them with one key
each. The keys that work are at the bottom:

```text
   ___         _              _                                        3 running
  | _ \___ _ _| |_ _ __  __ _| |_ ___ ___        |\      |\      |\
  |  _/ _ \ '_|  _| '  \/ _` |  _/ -_|_-<        |_\     |_\     |_\
  |_| \___/_|  \__|_|_|_\__,_|\__\___/__/    ~~\____/~~\____/~~\____/~~~~~~~~~~~

  localhost:3000  goes to accounting

  Running                       Port      Status           Memory   Running for
› ● accounting                  3000      Ready            412 MB   2h 14m
  ● shop                        3000      Ready            1.2 GB   38m
  ◌ travel                      3000      Starting          96 MB   6s

  Stopped
  ○ gallery                     3005      Stopped
  ○ bakery                      3000      Stopped
────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000, and plain localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, in a terminal
────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   u stop sending localhost:3000 here
  e setup   l start at login   / search   X stop all   q quit
```

Every running project has a boat in the port. The art makes way when your list needs the room.

- **Memory and CPU** are those of the project with everything it started. 100% is one whole core.
- **`R`** restarts a project as it runs, without a question. Its address waits for it.
- **`u`** sends plain `localhost` to a project, only on the ports that it has.
- **`l`** starts a project when you log in to the Mac, or no longer.
- **`enter`** also sets the port of a project that turns out to be on another one. It asks first.
- **`→`** lists the stopped worktrees of a project, which share its line until then. **`←`** folds
  them again.
- **`c`** on a project cleans up its finished worktrees. It says what would go and asks first. **`a`**
  in that question has Portmates do it [once a day](#cleaning-up-finished-work). Elsewhere `c`
  only forgets the finished worktrees, and the projects whose folder is gone.
- **`v`** shows what was cleaned up, brings it back, and has the worktrees that need you.

## Other ports and servers

**If your project isn't on port 3000**, tell Portmates once, before the first start. Use the port
that your sign-in callback names:

```sh
portmates setup --port 4519
```

Portmates keeps that itself, and writes nothing into your project. A project with several ports
needs a [portmates.json](#portmatesjson).

**If its server isn't a Node program**, it can't be moved by itself. If it reads the `PORT`
variable, that is enough. Otherwise write its usual port in braces where the command takes
it, and Portmates fills in the real one:

```sh
portmates start --wait -- wrangler dev --port {3000}
```

The port in braces has to be the project's own. With another one, Portmates doesn't start it, and
gives you the command that sets the port.

## Sign-ins, and the two ways to reach a project

|                                                      | Project window                  | Named address                                     |
| ---------------------------------------------------- | ------------------------------- | ------------------------------------------------- |
| How                                                  | `portmates open shop`           | `http://shop.localhost:3000`                      |
| What the page sees as its address                    | `http://localhost:3000`         | `http://shop.localhost:3000`                      |
| OAuth sign-in                                        | works                           | works                                             |
| Passkeys                                             | work                            | don't work                                        |
| Uploads to storage that only allows `localhost:3000` | work                            | don't work                                        |
| Browser                                              | a window of its own             | your usual one, if it is Chrome or based on it    |
| Good for                                             | working on a project for longer | a quick look, `curl`, and coding agents' browsers |

**A project window** is a browser with a profile of its own for each project. Sign-ins and
cookies of different projects never mix, and you stay signed in. It has none of your usual
extensions or passwords. The browser shows a bar about an "unsupported command-line flag" in the
first tab. That flag is what leads `localhost:3000` to this project, and nothing is wrong.

Portmates takes Google Chrome if you have it, else Edge, Brave, Vivaldi, Chromium or an early
version of Chrome. Only Google Chrome and Chrome for Testing have been tried so far. The others
are built on the same code. To choose one yourself, set `PORTMATES_CHROME` to its `.app`, for
example `/Applications/Brave Browser.app`. A project stays with the browser that first opened its
window, since another one would lose its sign-ins. `portmates forget` ends that.

**At a named address**, Portmates' proxy passes requests on to the project. The sign-in
provider sends you back to plain `localhost:3000`, and the proxy knows which project
started that sign-in and brings you there. If it didn't see the sign-in start, it asks you
which project it was for.

**A project that is stopped** can be started from its address. The page there says why it isn't
running, and has a button. Once the project answers, the address that you asked for opens. Only that
button starts it, never a request alone. This works while another project runs, and after the last one
was stopped because nobody used it.

**Plain `localhost:3000`** in your usual browser shows the list of running projects, and the stopped
ones that you used last. For tools that can't use another address, `portmates use shop` sends it to
one project. Each port can have its own: this changes only the ports that shop has. Projects that
take turns there see each other's cookies.

**A project that restarts** keeps its address. After a change to `.env.local`, for example, run
`portmates restart`, or press `R` in the dashboard. A page that you open meanwhile says so and goes
on by itself, and other requests wait up to 10 seconds. Only a project window can't wait: load a page
again there if it shows an error. A project in a terminal starts again in that terminal. A worktree
that [installs its packages](#installing-packages-in-worktrees) does that at a restart too, when the
lockfile changed.

## Worktrees

Start a git worktree like any other project, in its folder. It gets a name and an address of
its own, made from the repository's name and the worktree's folder: `shop-fix-login`.

- It uses the `portmates.json` of the main checkout if it has none itself, and follows the port
  that you chose there with `portmates setup --port`.
- It starts with the main checkout's command until you give it another one. The dashboard
  asks before it does that the first time. You can also choose
  [one script for all worktrees](#choosing-what-starts), such as `dev:local`.
- It has an address of its own, but not a database of its own. Worktrees of one project usually
  share a dev backend. [A backend for each worktree](docs/backends.md) shows how to change that.
- Install its dependencies first. Portmates refuses to start a worktree that has none, and
  gives you the command. Otherwise a worktree inside the main checkout would use the main
  checkout's packages without saying so. Portmates can also
  [install them itself](#installing-packages-in-worktrees).
- Read what the dev command does before you start it. Something like `convex dev && vite`
  uploads the worktree's code to the backend in its `.env.local`, which may be the one your
  main checkout uses.
- When its work is done, forget it with `c` in the dashboard or `portmates forget --finished`.
  A worktree is finished when it wasn't started for 2 days, git sees nothing unsaved in it, and
  its commits are in the main branch, or were pushed before its remote branch was deleted. Only
  what Portmates keeps goes. Its folder and its branch stay.
- To have the folders and branches of finished worktrees go too, let Portmates
  [clean up](#cleaning-up-finished-work). That can be undone for 7 days.
  `portmates forget --finished --delete-folders` deletes only the folders, for good. It asks first.

## Cleaning up finished work

Worktrees and local branches pile up when several people or agents work side by side. Portmates can
clean up after them once a day, in the projects that you choose:

```sh
portmates setup shop --clean-up on
```

Or press `a` after `c` in the dashboard, which first shows what would go. It is off until you choose
it. It then runs at 9:00, or when the Mac wakes after that, and ends when it is through.

**First it looks up what was merged**, with `git fetch --prune`. That downloads what changed on
GitHub, or wherever your `origin` is, and forgets the branches that were deleted there. It changes
no files and no local branches, and never anything on GitHub.

**Then these go:**

- Worktrees that nobody used for 2 days, with nothing unsaved in them and all commits in the main
  branch, also after a squash merge. Those that Portmates never started count too.
- Local branches whose work is in the main branch, and that nobody changed for 2 days. Never the main
  branch, or one that is checked out.

**For 7 days you can bring everything back**, with `v` in the dashboard or `portmates restore`. A
worktree comes back in the same folder, on its branch, with the files that only it had, such as its
`.env.local` or a local database. They are kept in `~/.portmates`, where only you can read them.
Packages aren't kept. After 7 days all of it is deleted for good.

**A worktree stays** while a program works in it, such as an agent or an editor's terminal, while
its project window is open, and when anything about it can't be told.

**Some need you**: those with unsaved files that nobody used for 7 days, those whose commits aren't in
the main branch after 14 days, and those in which a program was left running, such as a browser from
a test. Nothing happens to them until you decide in the dashboard: keep the files and clean up, stop
those programs, or never be asked about that one again.

**Agents can say when they are done**: `portmates done` in a worktree checks that nothing would be
lost. The worktree then goes at the next clean-up, without waiting 2 days. The
[agent skill](#coding-agents) tells them to.

## Coding agents

```sh
portmates skill install
```

This tells Claude Code and Codex to start dev servers through Portmates, instead of taking
port 3000 or picking another one. It shows which files it writes and asks first:
`~/.claude/skills/portmates-dev-server/SKILL.md` and
`~/.agents/skills/portmates-dev-server/SKILL.md`, each only if you use that tool. For other
tools, `portmates skill` prints the same text. `portmates update` keeps them up to date, unless you
changed them.

`portmates start --wait` and `portmates list --json` are made for scripts and agents.

## portmates.json

You only need this file if your project has several servers, or should have another name than its
folder. For one port that isn't 3000, [`portmates setup --port`](#choosing-what-starts) is enough.
Put it in the project's top folder:

```json
{
  "name": "shop",
  "apps": {
    "web": { "port": 3000 },
    "admin": { "port": 3001 }
  }
}
```

- `name` becomes the address, `http://shop.localhost:3000`. Without it, that is the folder's
  name.
- `apps` lists the ports that the start command opens, the main one first. Without it, that
  is one app, `web`, on the port chosen with `portmates setup --port`, or else 3000. Use the port
  that your sign-in callback names.

You don't have to commit it. **When the file lists `apps`, it counts**, and a port chosen with
`portmates setup --port` doesn't.

If a project answers on another port than Portmates expects, it says so and gives the command, or
the file, that puts it right. It never writes the file itself.

## Choosing what starts

Some projects need a second command beside the dev server. Choose both by the names of their
scripts in `package.json`:

```sh
portmates setup shop --start dev --with dev:convex
```

They start and stop together, and share one output. `portmates setup shop` shows what is
chosen, and `--none` takes it back.

This counts for starts in the background. `portmates run` runs exactly the command you give
it. A choice is only for that folder. What starts alongside never carries over to worktrees, because
two folders that push to the same backend overwrite each other's work.

If the dev command itself does that, choose once what the worktrees start with instead:

```sh
portmates setup shop --worktrees dev:local
```

From then on every worktree of shop starts with its own `dev:local`, unless you chose something for
that worktree alone. One that doesn't have the script, on an older branch for example, isn't started
with anything else: Portmates says so, and what to do. `portmates start -- <command>` still runs what
you give it. `--worktrees none` takes the choice back. In the dashboard, it is `w` in the setup (`e`)
of the main checkout.

### Installing packages in worktrees

```sh
portmates setup shop --install-in-worktrees on
```

From then on, a worktree of shop that has no packages installs them when it starts, and then starts.
Portmates takes the command from the lockfile, such as `bun install --frozen-lockfile` or `npm ci`,
which never changes that file. It installs again when the lockfile changed since, after a merge for
example.

- It is off until you choose it, for each project, because an install also runs the packages' own
  install scripts. `off` takes it back. In the dashboard, it is `i` in the setup of the main checkout.
- While it is off, the dashboard asks when you start such a worktree: `y` installs this time, and
  `a` always, for all worktrees of that project.
- The main checkout is never installed, and nothing is copied from it, such as `.env.local`.
- If the install fails, the project isn't started. You see the last lines it printed, and
  `portmates output` has the rest.

### The port

The port is a choice of its own:

```sh
portmates setup shop --port 4519
```

It works before the first start too, and `--port none` takes it back. Worktrees do follow this one,
until you choose another port for them. A project that runs keeps its port until its next start.
Several projects can have the same port: that is what Portmates is for. When a
[portmates.json](#portmatesjson) lists the ports, that file counts instead.

## Commands

Without a name, commands with `[name]` mean the project of the current folder.
`portmates <command> --help` says more about each.

| Command                        | What it does                                                      |
| ------------------------------ | ----------------------------------------------------------------- |
| `portmates`                    | Opens the dashboard                                               |
| `portmates run -- <command>`   | Starts this folder's project in the terminal                      |
| `portmates start [name]`       | Starts a project in the background, as it was started last        |
| `portmates start --wait`       | Also waits until it answers, and says where                       |
| `portmates start -- <command>` | Starts it with this command, and remembers it                     |
| `portmates setup [name]`       | Shows or chooses what a project and its worktrees start, its port |
| `portmates output [name]`      | Shows what a project in the background prints                     |
| `portmates restart [name]`     | Stops a project and starts it again as it ran. `--wait` as above  |
| `portmates stop [name]`        | Stops a project and everything it started                         |
| `portmates stop --all`         | Stops every project                                               |
| `portmates resume`             | Starts again what ran before `stop --all` or a restart of the Mac |
| `portmates open [name]`        | Opens the project's own browser window                            |
| `portmates autostart`          | Shows what starts at login. `on [name]` and `off [name]` choose   |
| `portmates idle [hours]`       | Shows or chooses when unused projects are stopped. `off`: never   |
| `portmates idle keep [name]`   | Never stops this project for that. `allow` undoes it              |
| `portmates list`               | Shows the projects and their addresses. `--json` for scripts      |
| `portmates use <name>`         | Sends plain `localhost` to a project, on the ports it has         |
| `portmates use --none`         | Stops doing that. With a name or a port, only for that one        |
| `portmates doctor`             | Looks for port conflicts and other problems, and changes nothing  |
| `portmates skill`              | Prints the instructions for coding agents                         |
| `portmates skill install`      | Installs them for Claude Code and Codex                           |
| `portmates clean-up`           | Shows what was cleaned up, what needs you and what can come back  |
| `portmates clean-up run`       | Cleans up now, in the projects where you chose that               |
| `portmates done`               | Says that this worktree's work is merged, so that it can go       |
| `portmates restore [name]`     | Brings back a worktree that was cleaned up, with its own files    |
| `portmates forget <name>`      | Removes a project's record, kept output and browser profile       |
| `portmates forget --gone`      | Does that for every project whose folder is gone                  |
| `portmates forget --finished`  | For finished worktrees. `--delete-folders`: their folders go too  |
| `portmates update`             | Installs the latest version of Portmates, and says what changed   |
| `portmates update --check`     | Only says whether there is one                                    |

A project in the background that nobody used for 4 hours is stopped. Using it means that something
connects to it, or stays connected, as an open page with live reload does. It starts again like any
other, or from the page at its address. Projects in a terminal are never stopped. After an hour
without use, the dashboard says when a project will stop, and `i` keeps it on.

**To have a project after a restart of the Mac**, press `l` in the dashboard, or run
`portmates autostart on shop`. It then starts in the background each time you log in, and stays on
when nobody uses it. None does unless you say so. If one doesn't start, the dashboard shows it as
failed, and `portmates output shop` says why.

## When something doesn't work

- **"Port 3000 is in use"**: another program was started without Portmates. Projects still
  run, and their windows work, but named addresses on that port lead to the other program.
  `portmates doctor` names it. Stop it, or start it through Portmates: when it is one
  of your projects, `m` in the dashboard does both. The addresses work a few seconds later.
- **A server that you start without Portmates finds its port in use**: Portmates listens on the ports
  of all your projects while any of them runs, not only on those of the running ones, so that a
  stopped one can be started from its address. It goes on after the last one was stopped because
  nobody used it. `portmates stop --all` gives the ports back, and so does stopping the last project
  yourself. Portmates never takes a port that another program has.
- **A project doesn't become ready**: `portmates output` shows what it printed. If its
  server is on another port than 3000, set that with `portmates setup --port <port>`. Portmates
  gives you the exact command when it finds the port. In the dashboard, `enter` sets it.
- **It ended, but its server was listening**: the start command launches the server and then ends,
  and a project ends with its command. Portmates names the program and its port. Start the
  command that keeps running instead, often called `serve`.
- **A project stopped by itself**: nobody had used it for a while. The last line of
  `portmates output` says so, and the page at its address. Start it again there. In the dashboard,
  `i` keeps it on from then on. See also `portmates idle`.
- **Nothing is cleaned up**: `portmates clean-up` says when it ran last and what went wrong, and
  `portmates doctor` checks whether macOS can run it. In the dashboard, `c` on the project says why a
  finished worktree stays.
- **A project didn't start when you logged in**: `portmates doctor` checks the login item, and
  says how to put it right. `portmates autostart run` does now what a login does.
- **Portmates itself was killed**, by `kill -9` for example: what the project had left running
  is ended within seconds, or at its next start. `portmates output` says so.
- **A project window still uses old ports**: quit that browser with Cmd+Q and open it again.
  Closing the window isn't enough.

## What it can't do

- It only runs on macOS.
- Project windows need Chrome or a browser based on it. Firefox and Safari can't do what they need.
- There is no HTTPS, and no access from other devices such as your phone. Sign in with Apple
  doesn't work, because Apple doesn't accept `localhost`.
- Passkeys, and uploads to storage that only allows `localhost:3000`, don't work at named
  addresses. Use the project window.
- It separates addresses, not data. Two worktrees with the same backend see and change the same
  data.
- Only the ports in `portmates.json` are moved, or else the one that you chose, or 3000. If two
  projects both insist on another port, a debugger's for example, they still get in each other's
  way.
- Servers that aren't Node programs have to take their port from `PORT` or from the command.
- Code that isn't Node and calls its own `http://localhost:3000`, such as a Cloudflare Worker
  during development, doesn't reach itself there.
- Each folder runs once. For a second copy of a project, use a git worktree.
- A project in the background can't ask you questions. Start it with `portmates run` then.
- After a restart of the Mac, addresses answer only once a project runs again. Only projects that
  you chose for it start, once you log in. `portmates resume` starts the others that ran.
- It is young: until version 1.0, commands and files may still change. The
  [changelog](CHANGELOG.md) says what did.

[What Portmates is for](docs/plan.md#left-out-on-purpose) says which of these are on purpose, and why.

## Privacy and security

**Nothing about you or your projects leaves your Mac.** Portmates has no telemetry and no account,
and never looks for a new version by itself. It only connects to this Mac, with two exceptions:

- When you run `portmates update`, with or without `--check`, your package manager asks its registry
  for Portmates, as it does for any package. That is npm's, unless you chose another.
- In projects that you have it clean up, git asks their `origin` once a day what is new there, as
  your own `git fetch` does.

Portmates has no
dependencies: what runs is Node's own library and the code in this repository. Project windows are
your ordinary browser, which talks to its maker as it always does.

**What it stores**, all in `~/.portmates`, which only your user can open:

| What            | Holds                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `registry.json` | Each project's name, folder, ports, and the command it was started with, exactly as you typed it   |
| `profiles/`     | The browser profile of each project window, with its cookies and sign-ins                          |
| `output/`       | Everything that projects in the background print, about 2 MB of each at most, until the next start |
| `login.log`     | What Portmates said when it started your projects at the last login                                |
| `clean-up/`     | What was cleaned up in the last 7 days, with the files that only those worktrees had, keys too     |
| `clean-up.log`  | What Portmates said at the last daily clean-up                                                     |
| `proxy.log`     | When the proxy and projects started and stopped, and errors. Nothing of what was in a request      |
| `hook/`         | The small file that your projects load, see below                                                  |

If you had a project start at login, there is also `portmates-login`, the script
that macOS runs when you log in, and one file outside that folder that tells macOS to:
`~/Library/LaunchAgents/com.portmates.login.plist`. The script runs once and ends. It opens your own
shell to find your programs, and has none of your variables in it. Both files go when no project
is marked any more.

If you have it clean up, there are two more like these: `portmates-clean-up`, which macOS runs once
a day, and `~/Library/LaunchAgents/com.portmates.clean-up.plist`. They go when no project is cleaned
up any more and nothing is kept. The commits that can still come back are held in the repository
itself, under `refs/portmates/kept`.

Two more files there, `registry.json.lock` and `proxy.lock`, keep processes out of each
other's way.

Don't type secrets into the start command, since that is kept. Variables you set in front of it
aren't.

**What Portmates itself never stores or logs:** the pages you open, query strings, cookies,
sign-in codes, tokens, and what requests and replies contain. Nor does the page that starts a project
show what the project printed: it says how to see that. To bring a sign-in back to the
right project, the proxy keeps a hash of its `state` value in memory, for 10 minutes at most.

**What it does to your projects:** it sets `PORT` and `PORTMATES_PORTS`, and adds a small file to
`NODE_OPTIONS` that every Node process of the project loads. That file moves servers from
the usual port to a private one, between 42000 and 42999, and leads the project's own calls to
its usual port there too. It does nothing else, and Portmates never changes your project's
files.

**Who can reach your projects:** the proxy, and the Node servers it moved, only listen on this Mac,
even if a server asks for every network interface. For other servers, `portmates doctor` tells you
when one is open to other devices. The proxy only answers to addresses that end in `localhost` and
to this Mac's own `127.0.0.1` and `[::1]`, so that a website can't reach your projects through a
name of its own. No website, no other project and no other user of this Mac can start a project
through its page: that takes a press of the button there. Any program on this Mac can reach them, as
with any dev server.

## Uninstall

1. Stop all projects first, because running ones use Portmates' files:

   ```sh
   portmates stop --all
   ```

2. Quit every project window with Cmd+Q.
3. Remove the program:

   ```sh
   npm uninstall -g portmates
   ```

4. Remove what it stored. This also deletes the sign-ins in your project windows, and the files of
   worktrees that were cleaned up in the last 7 days. The files in `LaunchAgents` are only there if
   you had a project start at login or cleaned up:

   ```sh
   rm -rf ~/.portmates
   rm -f ~/Library/LaunchAgents/com.portmates.{login,clean-up}.plist
   ```

5. If you installed the skill, remove it from both places:

   ```sh
   rm -rf ~/.claude/skills/portmates-dev-server ~/.agents/skills/portmates-dev-server
   ```

The proxy ends by itself about three minutes after `portmates stop --all`. A `portmates.json` in your
projects is the only other thing left, and it is yours: delete it if you don't need it.

## Help, and working on Portmates

- **Something doesn't work:** open an issue with what `portmates doctor` prints. Look through it
  first, and never paste tokens or keys. [CONTRIBUTING.md](CONTRIBUTING.md) says what helps.
- **A security problem:** please report it [privately](SECURITY.md).
- **Changing Portmates:** [CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the rules for tests.
  [docs/plan.md](docs/plan.md) says what it is for, and
  [docs/architecture.md](docs/architecture.md) how it behaves.

## Licence

[MIT](LICENSE)
