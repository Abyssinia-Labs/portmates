import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, constants, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { home } from "../paths.ts";

/** As long as a login gives the person's shell, see src/login-item.ts. */
const SHELL_MS = 30_000;

/** What belongs to the shell that was asked, and not to what a terminal would start. */
const OF_THE_SHELL = ["PORTMATES_SAY", "PORTMATES_MARK", "PWD", "OLDPWD", "SHLVL", "_"];

/** What a terminal has from macOS, before any shell. The proxy may have been started without it. */
const FROM_MACOS = `
[ -n "\${TMPDIR-}" ] || TMPDIR=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
[ -n "\${SSH_AUTH_SOCK-}" ] || SSH_AUTH_SOCK=$(/bin/launchctl getenv SSH_AUTH_SOCK)
[ -n "$SSH_AUTH_SOCK" ] || unset SSH_AUTH_SOCK
export TMPDIR \${SSH_AUTH_SOCK+SSH_AUTH_SOCK}
exec "$SHELL" -l -i -c 'exec /bin/sh -c "$PORTMATES_SAY"'`;

/** Between marks, since the shell's own startup files can print anything before it. */
const SAY = `printf '\\0%s\\0' "$PORTMATES_MARK"
/usr/bin/env -0
printf '%s\\0' "$PORTMATES_MARK"`;

/**
 * The environment that a project would get from `portmates start` in a new terminal in its
 * folder. The proxy's own has next to nothing in it: above all, not the PATH with bun or nvm's
 * node. So this starts the person's shell as a terminal does, like the login item, and asks it.
 * When it doesn't answer, the proxy's own has to do. Nothing of it is kept or logged.
 */
export async function terminalEnvironment(
  cwd: string,
  { shell = userShell(), patienceMs = SHELL_MS } = {},
): Promise<NodeJS.ProcessEnv> {
  const { username } = userInfo();
  const { PATH, HOME } = process.env;
  const own: NodeJS.ProcessEnv = {
    HOME,
    USER: username,
    LOGNAME: username,
    SHELL: shell,
    LANG: "en_US.UTF-8",
  };
  const said = await ask(cwd, { ...own, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, patienceMs);
  const env = said ?? { ...own, PATH };
  for (const name of OF_THE_SHELL) delete env[name];
  // npm is beside this Node. Last, so that the person's own goes first.
  env.PATH = [env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter);
  // The project has to end up in the registry that this proxy reads.
  env.PORTMATES_HOME = resolve(home());
  return env;
}

function userShell(): string {
  return userInfo().shell || "/bin/zsh";
}

function ask(
  cwd: string,
  env: NodeJS.ProcessEnv,
  patienceMs: number,
): Promise<NodeJS.ProcessEnv | null> {
  const mark = randomUUID();
  return new Promise((done) => {
    const child = spawn("/bin/sh", ["-c", FROM_MACOS], {
      cwd,
      env: { ...env, PORTMATES_SAY: SAY, PORTMATES_MARK: mark },
      // In a session of its own, where an interactive shell finds no terminal to wait for.
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let text = "";
    const finish = (answer: NodeJS.ProcessEnv | null): void => {
      clearTimeout(timer);
      child.stdout.destroy();
      done(answer);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        // It never started, or has just ended.
      }
      finish(null);
    }, patienceMs);
    child.once("error", () => finish(null));
    // Not when it closes: something that the startup files left running can hold it open.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
      const [, said, after] = text.split(`\0${mark}\0`);
      if (said !== undefined && after !== undefined) finish(parse(said));
    });
    child.stdout.once("end", () => finish(null));
  });
}

const parse = (said: string): NodeJS.ProcessEnv =>
  Object.fromEntries(
    said.split("\0").flatMap((entry) => {
      const at = entry.indexOf("=");
      return at > 0 ? [[entry.slice(0, at), entry.slice(at + 1)]] : [];
    }),
  );

/** Whether this program is there to be started, with the PATH of that environment. */
export async function isThere(program: string, cwd: string, env: NodeJS.ProcessEnv) {
  const places = program.includes("/")
    ? [resolve(cwd, program)]
    : (env.PATH ?? "").split(delimiter).map((dir) => resolve(cwd, join(dir, program)));
  for (const place of places) {
    try {
      await access(place, constants.X_OK);
      if ((await stat(place)).isFile()) return true;
    } catch {
      // Not there, or not a program.
    }
  }
  return false;
}
