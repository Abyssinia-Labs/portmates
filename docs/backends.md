# A backend for each worktree

Portmates gives every worktree an address of its own. It does nothing about what is behind
it: worktrees of one project usually share a dev backend, through the same `.env.local`.
Then one of them changes the data, the schema or the deployed functions, and the others get
that too.

What helps is a backend that runs on this computer, one for each worktree, started by a
script of the project itself. This page shows how to write one. Portmates needs no setting
for it, and knows nothing about any particular backend.

## The pattern

The project has a script, usually called `dev:local`, that starts everything it needs:

```sh
portmates start --wait -- npm run dev:local
```

Portmates remembers the command for this worktree, so later `portmates start --wait` is
enough. `portmates stop` ends everything that the script started, the backend included.

To have every worktree start with it, whatever the main checkout starts with, choose it once:

```sh
portmates setup shop --worktrees dev:local
```

A worktree whose branch doesn't have the script yet then isn't started with something else.

The script does five things:

1. **It takes its ports from `PORT`.** Portmates gives each worktree a `PORT` of its own,
   between 42000 and 42999, and keeps it. So `PORT` + 1000 and `PORT` + 2000 are different
   in each worktree too. A backend that picks a free port by itself can meet another one
   that starts at the same moment, or find its port taken the next day.
2. **It keeps its data in the worktree**, in a folder that git ignores. The data then goes
   when the worktree goes.
3. **It names the local backend itself**, instead of taking the one from `.env.local`. It
   also empties the variables that could lead to a shared or a real one: deploy keys, and
   the keys for mail and payments. A local backend with real keys sends real mail.
4. **It fills an empty database with made-up data**, the seed. Copying real data would
   leave real people's data in every worktree.
5. **It switches on a dev login**: a button that signs in as a made-up person, without a
   sign-in provider.

The seed and the dev login should refuse to run anywhere but on a local backend. Let them
check the backend's address, and not only a variable that somebody may set elsewhere.

## An example

With `"dev:local": "node scripts/dev-local.mjs"` in `package.json`, and this in
`scripts/dev-local.mjs`. The names of the variables and files are the project's own:

```js
import { spawn, spawnSync } from "node:child_process";

// Portmates gives each worktree a PORT of its own.
const apiPort = Number(process.env.PORT ?? 3000) + 1000;

const env = {
  ...process.env,
  API_PORT: String(apiPort),
  API_URL: `http://127.0.0.1:${apiPort}`,
  DATABASE_FILE: ".local/dev.db", // in this folder, and ignored by git
  DEV_LOGIN: "1",
  // Empty, so that nothing real is reached.
  DEPLOY_KEY: "",
  MAIL_API_KEY: "",
};

const seed = spawnSync("node", ["backend/seed.mjs"], { env, stdio: "inherit" });
if (seed.status !== 0) process.exit(1);

// When one of them ends, so does the script, and Portmates stops the other.
for (const args of [["backend/server.mjs"], ["web/server.mjs"]]) {
  spawn("node", args, { env, stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 1));
}
```

- The web server keeps its usual port, `3000`, and Portmates moves it. The backend's port
  isn't listed in `portmates.json`, because Portmates has nothing to do there.
- Let the web server pass requests for the backend on, as `/api` for example. The page then
  needs only its own address, whether that is `localhost:3000` or
  `shop-fix-login.localhost:3000`.
- Some tools read `.env.local` themselves. Check that an empty variable from the script wins
  over the one in the file, and don't copy `.env.local` into the worktree.

This example was tried with a small web server and backend, in a project and two worktrees at
once: each had its own data, kept it after a restart, and nothing ran on after a stop.

## What a local backend can't do

- **Webhooks** from outside don't arrive, because nothing outside reaches this Mac.
- **Real sign-ins** need the provider's keys in the local backend. The dev login is there so
  that most work doesn't need them.
- **Real data** isn't there. A problem that only shows with real data needs the shared backend.

For such work, use the shared backend from one checkout at a time.

## With Convex

[Convex can run on this computer](https://docs.convex.dev/cli/local-deployments), which it
calls a beta feature. This was seen with version 1.46, in empty projects and without an
account:

- **Ports:** it picks some from 3210 on, keeps them, and later refuses to start when another
  worktree's backend has them. Three first starts at the same moment collided. With ports
  made from `PORT`, several started at once, and again later.
- **Stopping:** ending only `convex dev` with SIGTERM leaves the backend running.
  `portmates stop` ends both.
- **`.env.local`:** where there is none, Convex writes one that names the local backend. Then
  `convex run` and `convex env set` go there too, and `convex deploy` refuses.
- **Keys:** `CONVEX_DEPLOYMENT_TOKEN` in `.env.local` wins over a local backend that the
  script names. So the script has to empty it.
- **Network:** each start looks up the newest version, and fails without a network unless the
  command names a version that is there already.
- **Other devices:** the backend listens on every network interface, not only on this Mac.

## Coding agents

An agent may start `dev:local` in a worktree without asking, since nothing shared is touched.
It asks before any other command that pushes, deploys or migrates something.
`portmates skill` has the exact text.

That is an instruction and no lock. If you are signed in to a backend's command line tool on this
Mac, an agent that runs it is signed in as you. Forbid the deploy command in the agent's own
permission settings if that matters to you.
