/** Git for what clean-up changes: one thing at a time, and never with a hook of the project. */
import { prepareGit } from "../finished.ts";
import { runWhole } from "../worktree-folder.ts";

/** Runs git and throws, with what it said, when that fails. */
export type Change = (args: string[], options?: { signal?: AbortSignal }) => Promise<void>;

/** What a connection needs: the person's keys, and the programs that know their passwords. */
const FOR_REMOTES = ["SSH_AUTH_SOCK", "SHELL", "LOGNAME", "LANG", "XDG_DATA_HOME", "GH_CONFIG_DIR"];

/**
 * Git that may change the repository at `top`. `restores`: it writes files as they were, with
 * the filters that the repository has for them, which `connects` too.
 */
export async function openChanges(
  top: string,
  { restores = false, connects = false } = {},
): Promise<Change> {
  const { program, begin } = await prepareGit(top, AbortSignal.timeout(10_000), [], {
    keepsFilters: restores,
  });
  const env: NodeJS.ProcessEnv = { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };
  for (const name of ["PATH", "HOME", "USER", "TMPDIR", "XDG_CONFIG_HOME", "DEVELOPER_DIR"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  if (connects || restores) {
    for (const name of FOR_REMOTES) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    // Nobody is there to answer.
    env.SSH_ASKPASS_REQUIRE = "never";
  } else env.GIT_ALLOW_PROTOCOL = "";
  return async (args, options = {}) => {
    const { code, said } = await runWhole(program, [...begin, ...args], { env, ...options });
    if (code !== 0) throw new Error(said);
  };
}

/** How long a remote may take before clean-up goes on with what was fetched last. */
const FETCH_MS = 60_000;

/**
 * Looks up what was merged, as `git fetch --prune origin` does. It changes no files and no
 * local branches. Returns why that didn't work, or null.
 */
export async function fetchMain(top: string): Promise<string | null> {
  try {
    const change = await openChanges(top, { connects: true });
    const args = ["--prune", "--quiet", "--no-write-fetch-head", "--no-recurse-submodules"];
    await change(["fetch", ...args, "origin"], { signal: AbortSignal.timeout(FETCH_MS) });
    return null;
  } catch (error) {
    if ((error as Error).name === "AbortError") return "the remote didn’t answer within a minute";
    // Its first line says what is wrong. A remote's address can hold a password.
    const [first = ""] = (error as Error).message.split("\n");
    return first.replace(/\/\/[^/@\s]*@/g, "//");
  }
}
