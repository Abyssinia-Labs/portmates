# Changelog

What changes for people who use Portmates. Versions follow
[semantic versioning](https://semver.org).

## Unreleased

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
