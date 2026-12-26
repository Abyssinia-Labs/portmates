# Changelog

What changes for people who use Portmates. Versions follow
[semantic versioning](https://semver.org).

## Unreleased

- `portmates update` installs the latest version, with the package manager that installed the one
  you have, and says what changed. `portmates update --check` only looks.
- Each port can have its own project at plain `localhost`. `portmates use shop` changes only the ports that shop has, and `portmates use --none` takes a project or a port.

## 0.2.0

- The dashboard opens with some art: a port, with a boat for each project that runs.

## 0.1.0

The first public version. The [README](README.md) says what it does, and what it can't do.
