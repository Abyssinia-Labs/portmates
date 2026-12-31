# Changelog

What changes for people who use Portmates. Versions follow
[semantic versioning](https://semver.org).

## Unreleased

- Portmates can clean up after finished work once a day, in the projects that you choose with
  `portmates setup <name> --clean-up on`. It looks up what was merged with `git fetch --prune`, and
  then deletes worktrees and local branches whose work is in the main branch and that nobody used for
  2 days. Worktrees that it never started count too. It is off until you choose it.
- Everything can come back for 7 days, with `portmates restore` or in the dashboard: the folder at
  the same commit, its branch, and files that only that worktree had, such as its `.env.local`.
- Worktrees that need a decision are never deleted by themselves: those with unsaved files, commits
  that aren't merged, or programs that were left running. The dashboard says so, and `v` shows them.
- In the dashboard, `c` on a project cleans up its finished worktrees. It shows what would go first.
  `a` has that happen once a day. This replaces `d`, which deleted folders for good.
- `portmates done` is an agent's last step in a worktree whose work is merged. It checks that nothing
  would be lost, and the worktree goes at the next clean-up. The agent skill says when.
- `portmates clean-up` shows how it went, and `portmates clean-up run` does it now.
- `portmates list --json` has `cleanUp`.

## 0.6.0

- `portmates restart` stops a project and starts it again as it ran: the same command, folder and
  what ran alongside. With `--wait` it returns once the project answers. A project in a terminal
  starts again in that terminal, if it was started there by this version or a later one.
- `R` in the dashboard does the same, without a question. The project says `Restarting` until it
  answers.
- While a project restarts, its address waits for it. A page that you open says that it is
  restarting and goes on by itself, and other requests wait up to 10 seconds instead of failing.
  A project window can't do that, as it leads straight to the project.
- `portmates list --json` has `restarting`.
- The agent skill uses `portmates restart --wait` instead of a stop and a start. Agents still ask
  first when the project ran before they came.
- Portmates can delete the folders of finished worktrees, with their packages. In the dashboard,
  press `c`, then `d`; in a terminal, run `portmates forget --finished --delete-folders`. It says how
  much space that frees and names what git doesn't keep, such as local test data, before it asks.
  Their branches stay.
- A folder stays when a program works in it, when it has a file of its own that git ignores, such as
  another `.env.local`, or when anything about it can't be told. Portmates says which and why. `y`
  still only forgets, and never deletes a folder.
- A new worktree can install its packages when it starts. `portmates setup --install-in-worktrees on`
  chooses that once for all worktrees of a project, and so does `i` in the dashboard's setup of the
  main checkout. It uses the lockfile and never changes it, and installs again when the lockfile
  changed, also at a restart. It is off until you choose it, and the main checkout is never installed.
- When it is off and you start a worktree without packages in the dashboard, it asks: `y` installs
  them this time, `a` always for that project's worktrees.
- While that goes on, the dashboard and `portmates list --json` say `Installing`, and so does the
  page at the project's address. `portmates output` shows what the install prints.
- `portmates list --json` has `installInWorktrees`, and the state `installing`.

## 0.5.0

- A stopped project can be started from its address. The page there says why it isn't running, has
  a button, and opens what you asked for once the project answers.
- The project list at plain `localhost` also names the stopped projects that you used last.
- While any project runs, Portmates listens on the ports of all your projects, and it goes on after
  the last one was stopped because nobody used it. A server that you start without Portmates finds
  its port taken more often. `portmates stop --all` gives the ports back.
- The dashboard puts a project and its stopped worktrees on one line. `→` shows them and `←` folds
  them again. It lists the 8 projects used last, instead of 5, and a project counts as used when
  one of its worktrees was.
- A stopped worktree whose work is done says `✓ Finished` in the dashboard, with the reason. `c`
  forgets those too, after a question that names them, and so does `portmates forget --finished`.
  Their folders and branches stay.
- `portmates setup --worktrees dev:local` chooses once what all of a project's worktrees start with.
  In the dashboard, press `w` in the main checkout's setup. A worktree that doesn't have that script
  isn't started with anything else: Portmates says so, and what to do.
- `portmates list --json` has `finished`, `worktreeScript` and `missingScript`, and says in
  `start.from` where a start command comes from.
- The agent skill uses what was chosen for worktrees without asking, and offers to choose it when a
  project has a script that runs its backend on this computer.
- When a Vite or Astro server finds its port taken by another project and moves to the next one,
  Portmates suggests its usual port instead of the one it ended up on.
- `portmates doctor` no longer calls it a problem when another program has a port that only stopped
  projects use, and says when Portmates keeps ports for stopped projects.

## 0.4.0

- A project that starts when you log in now also stays on when nobody uses it.
- The dashboard shows how much memory and CPU each project uses, with everything it started.
- `l` in the dashboard starts a project when you log in, or no longer. After a restart, `r` still
  offers the other projects that ran, while only those from login run.
- When a project turns out to be on another port, `enter` in the dashboard sets that port and starts
  the project again, after a question.
- The dashboard says for each port where plain `localhost` goes, and `u` names the port it changes.
- Projects whose folder is gone share one line in the dashboard, and `c` forgets them from any row.
- `portmates doctor` names all projects whose folder is gone in one line, with the one command that
  forgets them: `portmates forget --gone`.

## 0.3.0

- `portmates update` installs the latest version, with the package manager that installed the one
  you have, and says what changed. `portmates update --check` only looks.
- Each port can have its own project at plain `localhost`. `portmates use shop` changes only the
  ports that shop has, and `portmates use --none` takes a project or a port.
- `portmates setup --port 4519` sets a project's port without a `portmates.json`. When a project
  turns out to be on another port, or its start command launches the server and ends, Portmates
  says so and gives the command that puts it right.
- `portmates autostart on` marks a project that starts when you log in, such as after a restart
  of the Mac. None does unless you say so.

## 0.2.0

- The dashboard opens with some art: a port, with a boat for each project that runs.

## 0.1.0

The first public version. The [README](README.md) says what it does, and what it can't do.
