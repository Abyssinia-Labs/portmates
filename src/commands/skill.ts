import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { PortmatesError } from "../types.ts";
import { type Context, errorText, joined, printable, UsageError } from "./context.ts";

/** The same place from `src/commands/` and from `dist/commands/`. */
const SKILL = new URL("../../skill/SKILL.md", import.meta.url);

/** A skill's folder has to be called what its front matter says. */
const NAME = "portmates-dev-server";

/**
 * Where each tool looks for a person's own skills, and the folder that shows it is used here:
 * https://code.claude.com/docs/en/skills and https://learn.chatgpt.com/docs/build-skills
 */
const TOOLS = [
  { tool: "Claude Code", sign: ".claude", skills: [".claude", "skills"] },
  { tool: "Codex", sign: ".codex", skills: [".agents", "skills"] },
];

/** One file to write, for one tool or for several that share a skills folder. */
interface Target {
  tools: string[];
  /** The skills folder, links resolved when it is there. */
  skills: string;
  file: string;
  state: "missing" | "outdated" | "current";
}

/** Prints the instructions for coding agents, or installs them. */
export async function skill(
  context: Context,
  action: string | undefined,
  yes: boolean,
): Promise<number> {
  const text = await readFile(SKILL, "utf8");
  if (action === undefined) {
    context.out(text.replace(/\n$/, ""));
    return 0;
  }
  if (action !== "install") {
    throw new UsageError(
      `There is no "${printable(action)}" for the skill. ` +
        "`portmates skill` prints it, and `portmates skill install` installs it.",
    );
  }
  return install(context, text, yes);
}

async function install(context: Context, text: string, yes: boolean): Promise<number> {
  const { homeDir, out, err } = context;
  const tilde = tildeFor(homeDir);
  const { targets, problems } = await findTargets(homeDir, text, tilde);
  if (targets.length === 0 && problems.length === 0) {
    throw new PortmatesError(
      `Neither Claude Code nor Codex seems to be used here: there is no ${joined(
        TOOLS.map(({ sign }) => `~/${sign}`),
      )}. For another tool, save what \`portmates skill\` prints where it looks for skills.`,
    );
  }
  for (const { tool, reason } of problems) err(`Not installed for ${tool}: ${reason}`);
  const failed = problems.length > 0 ? 1 : 0;

  for (const { tools, file, state } of targets) {
    if (state === "current") out(`${joined(tools)} already has it: ${tilde(file)}`);
  }
  const pending = targets.filter(({ state }) => state !== "current");
  if (pending.length === 0) return failed;

  const lines = pending.map(
    ({ tools, file, state }) =>
      `  ${tilde(file)}  (${joined(tools)}${state === "outdated" ? ", replaces an older one" : ""})`,
  );
  if (!yes) {
    if (context.confirm === null) {
      throw new PortmatesError(
        `Installing the skill has to be confirmed, and there is no terminal to ask in. ` +
          `Add --yes to confirm it. It writes:\n${lines.join("\n")}`,
      );
    }
    out(`This tells coding agents to start projects through Portmates. It writes:`);
    out(lines.join("\n"));
    if (!(await context.confirm("Install it?"))) {
      out("Nothing was changed.");
      return 1;
    }
  }

  let code = failed;
  for (const target of pending) {
    try {
      await write(target, text, tilde);
      out(`Installed for ${joined(target.tools)}: ${tilde(target.file)}`);
    } catch (error) {
      err(`Not installed for ${joined(target.tools)}: ${errorText(error)}`);
      code = 1;
    }
  }
  return code;
}

/**
 * After an update: brings the installed instructions to what `source` says now. Doesn't
 * install them anywhere else, and leaves alone what somebody changed.
 */
export async function refreshSkill(
  { homeDir, out, err }: Pick<Context, "homeDir" | "out" | "err">,
  source: string,
): Promise<void> {
  const tilde = tildeFor(homeDir);
  const text = await readFile(source, "utf8").catch(() => null);
  if (text === null) return;
  const { targets, problems } = await findTargets(homeDir, text, tilde);
  for (const target of targets.filter(({ state }) => state === "outdated")) {
    const tool = joined(target.tools);
    try {
      await write(target, text, tilde);
      out(`Updated the agent instructions for ${tool}: ${tilde(target.file)}`);
    } catch (error) {
      problems.push({ tool, reason: errorText(error) });
    }
  }
  for (const { tool, reason } of problems) {
    err(`The agent instructions for ${tool} weren't updated: ${reason}`);
  }
}

const tildeFor = (homeDir: string) => (path: string) =>
  printable(path.startsWith(`${homeDir}/`) ? `~${path.slice(homeDir.length)}` : path);

async function findTargets(
  homeDir: string,
  text: string,
  tilde: (path: string) => string,
): Promise<{ targets: Target[]; problems: { tool: string; reason: string }[] }> {
  const targets: Target[] = [];
  const problems: { tool: string; reason: string }[] = [];
  for (const { tool, sign, skills: parts } of TOOLS) {
    if (!(await isFolder(join(homeDir, sign)))) continue;
    try {
      const skills = await resolved(join(homeDir, ...parts), tilde);
      const same = targets.find((target) => target.skills === skills);
      if (same) {
        same.tools.push(tool);
        continue;
      }
      const file = join(skills, NAME, "SKILL.md");
      targets.push({ tools: [tool], skills, file, state: await inspect(skills, text, tilde) });
    } catch (error) {
      problems.push({ tool, reason: errorText(error) });
    }
  }
  return { targets, problems };
}

/**
 * The skills folder itself may be a link, for people who keep their settings elsewhere.
 * Then what gets named and written is the folder it leads to.
 */
async function resolved(skills: string, tilde: (path: string) => string): Promise<string> {
  if ((await kind(skills)) === "missing") return skills;
  if (!(await isFolder(skills))) {
    throw new PortmatesError(
      `${tilde(skills)} isn't a folder, or is a link that leads nowhere. ` +
        "Move it away or repair it, then run `portmates skill install`.",
    );
  }
  return realpath(skills);
}

/** What is at the target now. Throws when it isn't ours to replace. */
async function inspect(
  skills: string,
  text: string,
  tilde: (path: string) => string,
): Promise<Target["state"]> {
  const dir = join(skills, NAME);
  const file = join(dir, "SKILL.md");
  const dirKind = await kind(dir);
  if (dirKind === "missing") return "missing";
  if (dirKind !== "folder") throw notOurs(tilde(dir), dirKind);
  const fileKind = await kind(file);
  if (fileKind === "missing") return "missing";
  if (fileKind !== "file") throw notOurs(tilde(file), fileKind);

  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  const there = await handle.readFile("utf8").finally(() => handle.close());
  if (there === text || there === signed(text)) return "current";
  if (!isSigned(there)) {
    throw new PortmatesError(
      `${tilde(file)} wasn't written by Portmates, or was changed since. ` +
        "Move it away, then run `portmates skill install`.",
    );
  }
  return "outdated";
}

const notOurs = (path: string, what: string): PortmatesError =>
  new PortmatesError(
    `${path} is ${what === "link" ? "a link" : "something else"}, and Portmates only replaces ` +
      "what it wrote itself. Move it away, then run `portmates skill install`.",
  );

async function write(
  { skills, file }: Target,
  text: string,
  tilde: (path: string) => string,
): Promise<void> {
  await mkdir(skills, { recursive: true });
  // Looked at again, because it may have changed while the question was open.
  await inspect(skills, text, tilde);
  await mkdir(join(skills, NAME), { recursive: true });
  // Renaming replaces whatever is there and never writes through a link.
  const temporary = `${file}.${randomUUID()}`;
  try {
    const handle = await open(temporary, "wx", 0o644);
    await handle.writeFile(signed(text)).finally(() => handle.close());
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The last line says who wrote the file, and shows whether somebody changed it since. */
const signed = (text: string): string =>
  `${text}\n<!-- Written by \`portmates skill install\`. ${hash(text)} -->\n`;

function isSigned(there: string): boolean {
  const end = there.lastIndexOf("\n<!-- ");
  return end !== -1 && there === signed(there.slice(0, end));
}

async function kind(path: string): Promise<"missing" | "folder" | "file" | "link" | "other"> {
  try {
    const found = await lstat(path);
    if (found.isSymbolicLink()) return "link";
    if (found.isDirectory()) return "folder";
    return found.isFile() ? "file" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
