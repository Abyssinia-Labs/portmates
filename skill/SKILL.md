---
name: portmates-dev-server
description: Start, reach, check and stop a local web project's dev server through Portmates, so that many projects and git worktrees run on localhost:3000 at once. Use on this Mac whenever a dev server is needed or involved, before running `bun run dev`, `npm run dev`, `next dev`, `vite`, `wrangler dev` or the like, before opening a localhost page in a browser, and when a port such as 3000 is already in use.
---

# Dev servers through Portmates

Several projects, worktrees and agents share this Mac, and each project believes
it is at its usual address, `http://localhost:3000` for most. Portmates gives each
one a private port and an address of its own, and sign-ins still work there.

- Never run the dev command directly, such as `bun run dev`.
- Never pick another port, and never end whatever holds port 3000. With Portmates
  there is no conflict to avoid.

## A project that Portmates doesn't know yet

It is new when `portmates list --json` has no entry whose `dir` is your checkout or,
in a worktree, the main checkout. Portmates takes port 3000 for granted, so find out
the real one before the first start:

1. Look for the port in the dev command and the scripts it calls, the server's own
   config (such as `server.port` in `vite.config.ts`), the README and `.env.example`.
   Its `SITE_URL` or sign-in callback address says which one counts.
2. If it is 3000, or a `portmates.json` names it already, there is nothing to set up.
   If it is another one, tell Portmates, in the project's folder. For a worktree, do it in
   the main checkout's folder, since all worktrees follow that. It changes no files in the
   project, so you don't need to ask. Say that you did it:

   ```sh
   portmates setup --port 3005
   ```

   Only a start command that opens several ports needs a `portmates.json` instead, in the
   repository's top folder, or in the main checkout's for a worktree. If the person asked
   you to set the project up in Portmates, add it and say so. Otherwise ask first. Leave
   it uncommitted unless they want it committed: it works either way, also for the
   worktrees.

   ```json
   { "apps": { "web": { "port": 3005 }, "admin": { "port": 3006 } } }
   ```

   List only what the start command itself starts, one entry for each port, because
   `start --wait` waits for all of them. When this file lists ports, it counts, and
   `portmates setup --port` is refused.
3. Read what the dev command does, as described for worktrees below. If it pushes,
   deploys or migrates something, ask first.
4. Install its dependencies, as described below, if they aren't there. Then start it
   with its usual command, from the top folder. A Node server needs no port
   in it, even if its own is fixed. Later starts repeat the command. The list
   shows it under `start` only while the project is stopped:

   ```sh
   portmates start --wait -- bun run dev
   ```

5. Open the address it prints. Tell the person the address, the command, and which
   scripts you left out, such as `dev:convex`. They can add those with `portmates setup`.

Keep the project's port, also when it isn't 3000: projects don't need to have the same
one. Moving it breaks sign-in until the backend's `SITE_URL` and every callback address
at the sign-in providers are changed too, so only do that when the person asks for it.

## In a worktree, look before the first start

Starting a project can change a backend that other worktrees and the person use.
Some dev commands push or deploy: `convex dev && vite`, for example, uploads that
folder's functions to the backend in its `.env.local`, over the ones that are there.

**The person may have chosen what all worktrees start with**: `worktreeScript` of the main
checkout in `portmates list --json`. Then run `portmates start --wait` without a command, and
without asking. If it says that this worktree doesn't have that script (`missingScript` in the
list), nothing was started. Don't work around that with another command or script: tell the
person, and ask.

Otherwise, before you start a worktree for the first time:

1. Read what its dev command runs, in `package.json`, and follow it into the scripts
   it calls. `portmates list --json` shows the command under `start`; with
   `"guessed": true` it hasn't run in this folder yet.
2. If any of it pushes, deploys or migrates something, ask the person before you
   start it, also when the worktree has an `.env.local` already.
3. If `.env.local` or another file that git ignores is missing, ask the person
   before you copy it from the main checkout. With it, the worktree uses the same
   backend and data.

**A script that runs its backend on this computer needs no question.** Some projects
have one, usually `dev:local`. Read it first: it has to name a local backend itself,
rather than take the one in `.env.local`. Then start the worktree with it, and leave
`.env.local` where it is, without copying it from the main checkout:
`portmates start --wait -- bun run dev:local`, with the project's own package manager.
The next start repeats it. Ask only if you need real data, a webhook or a real
sign-in, which a local backend doesn't have. If the main checkout has
`"worktreeScript": null` in the list and starts with something else, offer the person once
to choose it for all worktrees, and run this only if they want it:
`portmates setup <main checkout's name> --worktrees dev:local`.

Otherwise make it one question that says what would be pushed, and to where. Useful to know:
whether the worktree's `.env.local` is the same as the main checkout's (`cmp`, never
print what is in it), and whether the pushed folder differs from the main branch.
The person may want it started, a backend of its own for the worktree, or only the
part of the command that doesn't push: `portmates start --wait -- <that part>`, which
the next start repeats.

If you can't ask, don't start it. Do the rest of the work, and say what you couldn't
check and what you need to know.

## Install the dependencies first

**In a worktree, Portmates may do it.** If the main checkout has `"installInWorktrees": true` in
`portmates list --json`, the person chose that. Then just run `portmates start --wait`: it installs
what the lockfile says, also after that changed, and then starts the project. So does
`portmates restart --wait` when it runs already. That can take some minutes before the project's
own time begins, so run it in the background or with a long limit.
Before you test, build or type-check without starting the project, install them yourself.

In every other case, do it yourself. Don't turn that choice on without asking: it runs the install
scripts of packages in every worktree.

A new worktree or clone has no `node_modules`. Before its first start, install them in
its own top folder, with the package manager whose lockfile is there, and so that the
lockfile stays as it is: `bun install --frozen-lockfile`, `npm ci`,
`pnpm install --frozen-lockfile` or `yarn install --immutable`.

- Don't wait for an error to tell you. In a worktree inside the main checkout, such as
  `.claude/worktrees/…`, Node finds the main checkout's packages instead, and the
  project runs with versions that may not be its own.
- Don't link or copy `node_modules` from another checkout.
- Portmates refuses to start a worktree without them, and prints the command that
  installs them. Run that, then start it again.
- Install again when the lockfile changed, for example after a merge.
- If the lockfile doesn't match `package.json`, the install fails, also when Portmates runs it.
  Say so, rather than letting it rewrite the lockfile, unless changing dependencies is your
  task.

## Start it

In your own checkout or worktree:

```sh
portmates list --json     # is this folder's project running already?
portmates start --wait
```

`start --wait` starts the project in the background and returns once it answers:

```
shop-fix-login is ready at http://shop-fix-login.localhost:3000
```

It prints one line for each app. The name comes from the folder, so use the
address it prints instead of guessing one. If the project runs already, it only
waits until it is ready. Without that line the exit code is 1, and there is no address
to test: see "When something fails".

A project that nobody uses for a few hours is stopped, 4 unless the person chose
otherwise. So look again after a long pause. `portmates start --wait` starts it as
before.

Some changes only show after a restart: `.env.local`, or the code of a server that
doesn't reload by itself. If you started the project, run this in its folder. Don't stop
and start it instead: during a restart its address waits, and it runs the same command again.

```sh
portmates restart --wait
```

It prints `Ready at` and the address. If the project doesn't come back, the exit code is 1 and
the message has the last it printed: fix that, then run `portmates start --wait`. If it was
running before you came, somebody may be using it, also in your own worktree: say that it
needs a restart, and ask.

**When it says that it doesn't know how to start the project** (a stopped one with
`"start": null` and no `missingScript` in the list), give it the command once. The next
`portmates start --wait` repeats it:

```sh
portmates start --wait -- bun run dev
```

A server that isn't a Node program has to be told its private port. Write the
project's usual port (`portmates setup` shows which one Portmates has) in braces where
the command takes it, and Portmates fills in the private one. It has to be that port:
with another one, the project isn't started, and you get the command that sets it.

```sh
portmates start --wait -- wrangler dev --port {3000}
```

`portmates run -- <command>` is the same for a person's terminal. It stays in the
foreground, so you don't need it.

## Test it

Open the address that was printed, `http://<name>.localhost:<port>`, in your
browser or with `curl`. Signing in works there, OAuth included.

- Never plain `localhost`, on any port, even if the server's own output or the
  project's docs say so. That can be another project.
- Leave `SITE_URL`, callback addresses and the project's port as they are. They
  are meant to say `http://localhost:<port>`.
- Two things don't work at the named address: passkeys, and uploads to storage
  that only allows `http://localhost:<port>`. That isn't a bug in the project. They
  work in the person's own browser window for the project, where the address is that
  plain `localhost` one. `portmates open <name>` opens it while the project runs. You
  can't see or use that window, so tell the person what to check there.

## When something fails

- `portmates output` prints what this folder's project has printed. Read it first,
  and look for the error there.
- `portmates list --json` gives each project's `name`, `state`, `dir`, `branch`
  and addresses (`apps[].url`). Yours is the one whose `dir` is your checkout.
  `state` is `ready`, `installing` (its packages, before it starts), `starting`, `silent`
  (runs, but doesn't answer on every port), `stopped` or `failed`.
- When `start --wait` gives up after 120 seconds, the project still runs. Read its
  output before you start anything again.
- When it says that the project answers on another port, it prints the `portmates setup
  --port` command that puts that right, or the `portmates.json` when there is one or it
  needs several ports. Check that this is the project's usual port. Then run the command,
  or change the file as described for new projects, and run `portmates restart --wait`. If
  the output shows another port and `start --wait` didn't say so, the same applies.
- When it says that the command ended while something it had started was listening, that
  command only launches the server. Look in the scripts for the one that keeps running,
  such as `serve`, and start that.
- When it says that the project runs, but its address doesn't lead to it, another
  program has the port. Don't test at that address: something else answers there. The
  message names the program and how to stop it. Do that only if you started that program
  yourself. Otherwise tell the person which one it is, and ask.
- If `portmates` isn't installed or can't start the project, tell the person. Don't
  go around it with the dev command.

## Stop it

When you are done, run `portmates stop` in the same folder, if you started the
project yourself. Leave it running if the person wants to look at it next, and say
so. If it was running before you came, leave it running too. Never stop another
project or worktree: it belongs to the person or to another agent.

## When the work is merged

If you worked in a git worktree and its work is merged, run `portmates done` there as your very last
step, also when you never started a server. It stops the worktree's dev server and checks that
nothing would be lost.

- When it says that the worktree is done, leave the folder where it is. Portmates deletes it later,
  and it can come back for 7 days. If you were told to remove your worktree yourself, that
  comes first: do so, and skip this.
- When it says that it can't go yet, it names what is in the way. Commit or stop only what is yours,
  and run it again. Otherwise tell the person what it said.
- When it says that clean-up is off, it did nothing, so stop your server as above. Don't turn it on:
  that is the person's choice.
- Never say it for a worktree that somebody else works in, or whose work isn't merged.

## Ask the person first

- **Extras**, such as `dev:convex`, which `portmates setup` can start along with a
  project. In a worktree they are off on purpose. `convex dev` pushes that folder's
  functions to the backend it is set up for, and other worktrees may share that
  backend. Don't switch them on, and don't run such a script directly either. If
  your change needs it, test what you can without it, say what you couldn't see on
  the page and why, and ask.
- **`portmates use`, `forget`, `stop --all`, `resume` and `idle` with a value** change
  things for everybody on this Mac. Run them only when the person asks for it.
- **`portmates setup --clean-up on` and `portmates clean-up run`** delete worktrees and branches of
  others too. Run them only when the person asks for that.
- **`portmates forget --finished --delete-folders`** deletes the folders of worktrees, and that
  can't be undone. Never run it, with or without `--yes`, unless the person asks for exactly that.
