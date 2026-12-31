# What Portmates is for

The goal, how Portmates decides, and what it leaves out on purpose. The exact behaviour is in
[architecture.md](architecture.md), and the README says how to use it.

## Goal

Run any number of projects and git worktrees at once. Each keeps believing it is at its usual
address, such as `http://localhost:3000`, and nothing changes in the consoles of sign-in
providers, in `SITE_URL`, in storage rules or in the app's code.

It is for people who work on several web projects, or on several worktrees of one, and for the
coding agents that work beside them.

## Two ways to reach a project

**Project window (main way).** `portmates open shop` opens a browser with a profile of its own, in
which `localhost:3000` _is_ shop. Sign-ins, uploads, passkeys and hardcoded URLs need no
special handling, and no proxy is involved.

**Named address (light way).** `http://shop.localhost:3000` works in Chrome and browsers based on
it, in `curl` and in agents' browsers. The proxy routes by name and sends each OAuth callback to
the project that started that sign-in. The browser's origin differs here, so passkeys, and uploads
to storage that allows only `http://localhost:3000`, don't work. That is expected.

## How it decides

1. **The project stays as it is.** Portmates never writes into a project's folder. When a
   `portmates.json` is needed, it shows the file, and a person adds it. What somebody chose for
   themselves is kept outside, in Portmates' own folder. The one exception is deleting
   finished worktrees and merged local branches, where a person chose that. The section about
   clean-up says how. A main checkout is never touched.
2. **It asks before it guesses.** A command that ran here before starts at once. One that comes
   from `package.json`, or from the main checkout, is a guess, so the dashboard asks first.
3. **Ready means reachable.** `start --wait` prints an address only when it leads to this
   project. Otherwise a person or an agent would test the wrong app and not notice.
4. **It ends only what it knows.** Portmates stops what it started. A program from outside is
   only stopped after a question, one process at a time, after checking that it is still the
   same one, and never by force.
5. **When it can't tell whether something is in use, it is in use.** Stopping what somebody
   needs is much worse than leaving something on.
6. **Nothing shared changes by itself.** See the next section.
7. **It keeps little and sends nothing.** No query strings, cookies, codes, tokens or bodies are
   logged or stored. There are two exceptions, and both stay on this Mac: what a project in the
   background prints, and for 7 days the files that only a cleaned up worktree had.
8. **It has no dependencies.** It sits between people and their sign-ins, so what runs should be
   short enough to read: Node's own library and this repository.

## Worktrees and extras

A worktree has an address of its own, and takes over the ports and the start command of its
main checkout.

**A person can choose another command for all worktrees, once.** The main checkout's command may
change a backend that they share, and a script such as `dev:local` doesn't. The choice counts
before what a worktree ran last, so it also counts for worktrees from before it. A worktree
without that script isn't started at all: falling back to the main checkout's command is what the
choice is there to prevent.

**An extra never starts in a worktree by itself.** An extra is a second command that starts with
the project, such as `convex dev`. That one pushes the functions of the folder it runs in to the
backend that the folder is set up for. Two worktrees with the same `.env.local` would
overwrite each other's. So a worktree takes over the main checkout's start command, never its
extras.

Portmates separates addresses, not data. [backends.md](backends.md) shows how a project can give
each worktree a backend of its own. Portmates knows nothing about particular backends, so that
any of them works.

## Installing packages

A new worktree has no packages, so it can't start. Portmates says which command installs them.
Running a project's install scripts is somebody's decision, so it only does it itself where a
person chose that, within these limits:

- **Off by default, and chosen per project.** One choice counts for all worktrees of a project. In
  the dashboard a person can also say yes for one time.
- **Only in worktrees.** The main checkout is the person's own, so Portmates never installs there.
- **Only what the lockfile says,** with the command that never changes it. When that fails,
  Portmates says so, and never tries a looser one. Without a lockfile it installs nothing.
- **Nothing is copied from the main checkout.** `.env.local` least of all: with it, a worktree would
  use the same backend.
- **No web page can choose it.** The button on a project's page installs only where the choice was
  made before.

## Starting at login

After a restart of the Mac nothing runs, and `portmates resume` needs somebody to type it. Coding
agents then can't reach a project that they rely on. So a person can choose projects that start
when they log in, within these limits:

- **Off by default.** Nothing is installed until somebody marks a project.
- **Chosen per project.** What ran before isn't started by itself: that stays with `resume`.
- **One login item, only while a project is marked.** It goes with the last of them.
- **It runs once and ends.** Nothing keeps it alive, and nothing starts a project again that
  ended or was stopped.
- **Nothing is guessed.** At login nobody can be asked, so only a project whose command is known
  can be marked.
- **Nothing from the environment is kept.** The login item starts the person's own shell to find
  their programs, as a terminal does.

## Cleaning up finished work

People and agents who work side by side make a worktree for each task, and nobody takes them away.
They cost space, and nobody can tell which are still needed. So Portmates can do it once a day, within
these limits:

- **Off by default, and chosen per repository.** Nothing is installed until somebody chooses it.
  Then it doesn't ask each time, since nobody is there to answer at 9:00.
- **Only what is certainly done.** Its work is in the main branch, nothing in it is unsaved, nobody
  used it for 2 days, and no program works in it. What can't be told stays.
- **Git deletes it, never with force.**
- **Everything can come back for 7 days**, with the files that only that worktree had. What is a
  mistake usually shows within a day or two, and a longer time would keep keys around for nothing.
- **The rest is a question for a person**, and never answered by waiting. An agent can only say that
  its own worktree is done.
- **It asks the remote what was merged, and changes nothing there.** Most work is merged on GitHub,
  so without that nothing would ever be finished here. It is the one time Portmates has git connect.
- **It runs once a day and ends.** The daily item goes when nobody needs it any more.
- **A main checkout, the main branch and what is checked out are never touched.**

It doesn't make worktrees smaller. Package managers share packages between them already: pnpm and
bun do that by themselves, and one folder of packages for several branches would have them
run with versions that aren't theirs.

## Known limits

- A project started in the background has no terminal: it can't ask questions, and it gets the
  environment of the terminal that `portmates` runs in.
- With `portmates use`, plain `localhost:3000` in an ordinary browser is shared: each project
  that takes it sees the cookies, storage and service workers that earlier ones left there.
  Project windows and named addresses keep them apart.
- Private ports can be reached directly by anything on this Mac, as any dev server can. The
  app's own Host and Origin checks apply there.
- Code that isn't Node can't be redirected. A Cloudflare Worker that calls its own
  `http://localhost:3000` during development reaches the proxy, so it gets the project list,
  or the default project if `portmates use` set one.
- A provider's address must be the one the app is set up for. If a project's `SITE_URL` names
  another port than its dev command, `portmates.json` and the command have to use the
  `SITE_URL` one.

## Left out on purpose

- **HTTPS.** The point is to keep the `http://localhost:3000` that projects and sign-in
  providers are set up for. Another scheme would be another address, and would need a
  certificate that this Mac trusts.
- **Sign in with Apple**, for the same reason: Apple
  [doesn't accept localhost](https://developer.apple.com/forums/thread/758513) as an address
  to return to, with or without Portmates.
- **Access from other devices.** Everything listens on this Mac only. Dev servers aren't made
  to be reached by others, and the proxy rewrites the header that many of them check to
  protect themselves.
- **Project windows in Safari and Firefox.** The window relies on a switch that leads one address
  to another port, which only Chrome and browsers based on it have.
- **Windows and Linux.** They aren't supported now. Portmates uses macOS itself in several
  places: to find who holds a port, to see whether a project is used, to lock its files and to
  open the browser.
- **A graphical app.** The dashboard is in the terminal, where dev servers are started anyway.
- **Anything that runs all the time.** What starts projects at login runs once and ends, and so
  does the daily clean-up. The
  proxy ends by itself after a person stopped the last project. It stays only after the last one was
  stopped because nobody used it, so that it can be started from its address. Nothing starts the
  proxy after a restart of the Mac.
- **Looking for new versions by itself.** `portmates update` does it when somebody asks.
- **Telemetry and accounts.** There is nothing to send, and nobody to send it to.
