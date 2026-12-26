// Copies of a pretend Portmates, the package managers that installed them, and a registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { Copy } from "../../src/commands/package-managers.ts";
import { update } from "../../src/commands/update.ts";
import { PortmatesError } from "../../src/types.ts";
import { fake } from "../cli/fakes.ts";
import { folder, tempFolder } from "../registry/helpers.ts";

export const CHANGELOG = `# Changelog

What changes.

## Unreleased

- Not out yet.

## 1.2.0

- A second thing.

## 1.1.0

- A first thing,
  in two lines.

## 1.0.0

The first version.
`;

/** What a release has that an update looks at. `broken`: it doesn't start. */
export function makePackage(dir: string, version: string, broken = false): string {
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const manifest = {
    name: "portmates",
    version,
    type: "module",
    bin: { portmates: "dist/cli.js" },
  };
  write("package.json", JSON.stringify(manifest));
  write("CHANGELOG.md", CHANGELOG);
  write("skill/SKILL.md", `Instructions of ${version}\n`);
  write(
    "dist/cli.js",
    `#!/usr/bin/env node\n${broken ? "throw new Error('broken')" : `console.log("${version}")`};\n`,
  );
  chmodSync(join(dir, "dist/cli.js"), 0o755);
  write(
    "dist/proxy/index.js",
    `import { writeFileSync } from "node:fs";
export async function ensureProxy() {
  if (process.env.NO_PROXY_TODAY) throw new Error("no proxy today");
  writeFileSync(process.env.PORTMATES_HOME + "/proxy", "${version}");
}\n`,
  );
  return dir;
}

/** What a pretend package manager does when its arguments begin with `when`. */
export interface Rule {
  when: string;
  out?: string;
  err?: string;
  code?: number;
  /** Puts this folder there. */
  copy?: [from: string, to: string];
}

const MANAGER = `
const { appendFileSync, cpSync, readFileSync, rmSync } = require("node:fs");
const line = process.argv.slice(2).join(" ");
appendFileSync(__filename + ".log", line + "\\n");
const rules = JSON.parse(readFileSync(__filename + ".json", "utf8"));
const rule = rules.find(({ when }) => line.startsWith(when)) ?? { code: 99, err: "unexpected: " + line };
if (rule.copy) {
  rmSync(rule.copy[1], { recursive: true, force: true });
  cpSync(rule.copy[0], rule.copy[1], { recursive: true });
}
process.stdout.write(rule.out ?? "");
process.stderr.write(rule.err ?? "");
process.exitCode = rule.code ?? 0;
`;

/** A person's Mac: their home folder, and a folder for programs that is on the PATH. */
export function world(t: TestContext) {
  const root = tempFolder(t);
  const home = folder(root, "person");
  mkdirSync(process.env.PORTMATES_HOME as string, { mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    // This Node first, and none of the person's real programs.
    PATH: [join(root, "programs"), "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    PORTMATES_HOME: process.env.PORTMATES_HOME,
  };
  const printed = { out: "", err: "" };
  const { context, running } = fake(root, {
    homeDir: home,
    out: (text) => {
      printed.out += `${text}\n`;
    },
    err: (text) => {
      printed.err += `${text}\n`;
    },
  });
  /** Each call replaces what it did before. */
  const manager = (path: string, rules: Rule[]) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `#!${process.execPath}\n${MANAGER}`);
    chmodSync(file, 0o755);
    writeFileSync(`${file}.json`, JSON.stringify(rules));
    return {
      calls: () =>
        existsSync(`${file}.log`) ? readFileSync(`${file}.log`, "utf8").trim().split("\n") : [],
    };
  };
  return {
    root,
    home,
    env,
    context,
    running,
    manager,
    async update(dir: string, { check = false, node = process.execPath } = {}) {
      printed.out = "";
      printed.err = "";
      const copy: Copy = { dir, node, env };
      try {
        return { code: await update(context, check, copy), error: "", ...printed };
      } catch (error) {
        if (!(error instanceof PortmatesError)) throw error;
        return { code: 1, error: error.message, ...printed };
      }
    },
    /** Which version's proxy was started. */
    proxy: () => {
      const file = join(process.env.PORTMATES_HOME as string, "proxy");
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
  };
}

/** A registry on this Mac, for the real npm. `state` can change while it runs. */
export async function registry(t: TestContext, root: string, versions: string[]) {
  const state = { latest: versions[0] as string, tarballs: true, answer: null as string | null };
  const tarballs = new Map(
    versions.map((version) => {
      const dir = folder(root, "packed", version);
      makePackage(join(dir, "package"), version);
      execFileSync("/usr/bin/tar", ["-czf", join(dir, "package.tgz"), "-C", dir, "package"]);
      return [version, readFileSync(join(dir, "package.tgz"))];
    }),
  );
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    const wanted = /portmates-([\d.]+)\.tgz$/.exec(url)?.[1];
    if (wanted) {
      if (!state.tarballs) response.writeHead(404);
      response.end(state.tarballs ? tarballs.get(wanted) : "not yet");
      return;
    }
    if (state.answer !== null) {
      response.end(state.answer);
      return;
    }
    const { port } = server.address() as AddressInfo;
    const all = [...tarballs].map(([version, tarball]) => {
      const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
      const at = `http://127.0.0.1:${port}/portmates/-/portmates-${version}.tgz`;
      const bin = { portmates: "dist/cli.js" };
      return [version, { name: "portmates", version, bin, dist: { tarball: at, integrity } }];
    });
    const tags = { latest: state.latest };
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({ name: "portmates", "dist-tags": tags, versions: Object.fromEntries(all) }),
    );
  });
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  t.after(close);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, state, close };
}
