# Portmates

Runs many local projects on the same localhost port, with OAuth logins that
still work. Read `docs/plan.md` (what and why) and `docs/architecture.md` (which
file does what, exact behaviour) before changing anything.

- TypeScript on Node 22.18+. **No runtime dependencies**: Node's standard library only.
- Node runs the source directly, so only erasable TypeScript syntax, and
  relative imports end in `.ts`.
- `src/hook/port-hook.cjs` is plain CommonJS that must load in Node 18.
- `bun run check` runs the type check, lint and tests. It must pass before each commit.
- Tests use `node:test`, set `PORTMATES_HOME` to a temp folder, use free ports,
  and stop what they start. Never use port 3000, 3001, 3005 or 5100 in a test,
  never touch `~/.portmates`, and never stop a process the test didn't start:
  people run the tests beside their real projects.
- Tests must be able to run at the same time as each other and finish quickly.
  Wait for a condition, never for a fixed time.
- Never log or store query strings, cookies, codes, tokens or bodies. The one
  thing kept as it comes is what a project started in the background prints
  (docs/architecture.md, "Starting in the background").
- Errors people see are `PortmatesError`: what happened, then what to do.
