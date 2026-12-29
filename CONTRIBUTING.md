# Contributing

## Reporting a problem

Open an issue with the bug form. Helpful to have:

- what `portmates doctor` prints. It changes nothing
- the versions: `portmates --version`, `node --version` and `sw_vers`
- the command you ran, and all of what it said

**Look through it before you paste it.** What a project prints (`portmates output`) can hold
tokens, keys and sign-in codes, and `doctor` names folders and programs. Take out what
nobody else should see. Issues are public.

Something that puts people's sign-ins or projects at risk doesn't belong in an issue: see
[SECURITY.md](SECURITY.md).

## Setting up

You need a Mac, Node 22.18 or newer, [Bun](https://bun.sh), and Google Chrome for some of the
tests. Without Chrome, those are skipped.

```sh
git clone https://github.com/Abyssinia-Labs/portmates.git
cd portmates
bun install --frozen-lockfile
bun run check
```

Node runs the source directly, so there is nothing to build while you work:
`node src/cli.ts --help`. To try something without touching the Portmates you use every day,
give it a home of its own, and a project on a port that nothing else uses:

```sh
export PORTMATES_HOME="$(mktemp -d)"
```

To use your own version every day instead of the one from npm, pack it and install that:

```sh
npm pack
npm install -g ./portmates-*.tgz
```

## Before you change something

Read [docs/plan.md](docs/plan.md), which says what Portmates is for and what it leaves out on
purpose, and the part of [docs/architecture.md](docs/architecture.md) that you change. For
anything bigger than a fix, open an issue first, so that nobody writes something that doesn't
fit.

- TypeScript that Node can run by itself: only syntax that can be erased, and relative imports
  that end in `.ts`.
- No runtime dependencies. Node's own library only.
- `src/hook/port-hook.cjs` runs inside people's projects. It is plain CommonJS and has to load in
  Node 18.
- Never log or store query strings, cookies, codes, tokens or bodies.
- An error that people see says what happened, and then what to do (`PortmatesError`).
- When behaviour changes, change `docs/architecture.md` too, and the README if people notice it.
  The screens in `docs/dashboard.md` are compared with the real ones by the tests.

## Tests

`bun run check` runs the type check, the linter and all tests, in about half a minute. It has to
pass. `node --test test/proxy/*.test.ts` runs one part.

People run the tests on the Mac they work on, beside real projects. So a test:

- sets `PORTMATES_HOME` to a temporary folder, and never touches `~/.portmates`
- uses free ports, and never one that a real project may have, such as 3000, 3001, 3005 or 5100
- stops everything it started, and never anything else
- can run at the same time as all others
- waits for a condition, never for a fixed time

A pull request is only ever checked on GitHub's own Mac. What is merged to `main` is checked on a
Mac of ours, through [latem](https://latem.dev) (`check-mac.yml`), and on GitHub's when ours
doesn't answer in ten minutes. A Mac is set up for that once:

```sh
latem repo add Abyssinia-Labs/portmates --allowed-refs main
latem vars set --repo portmates LATEM true
```

Then turn on `check-mac.yml`, and only that one, for the repository in latem. Give
`--allowed-refs` as it is here: without it the machine also takes pull requests, and here those
are anyone's code.

macOS hides the list of connections from latem's background service, so six tests that read it are
skipped there. They run on GitHub's Mac, for every pull request.

## Pull requests

Keep them small, with one change each, and say what was wrong and how you tried the fix. A fix
comes with a test that fails without it. The same check runs on GitHub, on Node 22.18 and a
current version. The first time, a maintainer may have to start it.

What you contribute is under the [MIT licence](LICENSE), like the rest.
