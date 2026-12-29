import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(import.meta.dirname, "../../.github/await-our-mac.sh");
const LATEM = 5520242;

type Check = { id: number; app: number; status: string; conclusion?: string };

/** What the script says when GitHub has these checks. `gh` runs the script's own filter with jq. */
function ask(checks: Check[] | null): { code: number | null; result: string } {
  const dir = mkdtempSync(join(tmpdir(), "portmates-mac-"));
  try {
    const body = {
      check_runs: checks?.map((c) => ({ ...c, app: { id: c.app }, html_url: "https://x.test/1" })),
    };
    writeFileSync(join(dir, "body.json"), JSON.stringify(body));
    writeFileSync(
      join(dir, "gh"),
      checks
        ? `#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = --jq ] && q=$2; shift; done\njq -r "$q" '${dir}/body.json'\n`
        : '#!/bin/bash\necho "HTTP 502" >&2\nexit 1\n',
    );
    chmodSync(join(dir, "gh"), 0o755);
    const output = join(dir, "output");
    const run = spawnSync("bash", [script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        COMMIT: "abc",
        GITHUB_REPOSITORY: "o/r",
        GITHUB_OUTPUT: output,
        WAIT_SECONDS: "0",
        POLL_SECONDS: "0",
      },
    });
    const result = existsSync(output) ? readFileSync(output, "utf8").trim() : "";
    return { code: run.status, result };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const done = (id: number, conclusion: string, app = LATEM): Check => ({
  id,
  app,
  status: "completed",
  conclusion,
});
const jq = spawnSync("jq", ["--version"]).status === 0;

test("a check of main on our Mac decides, and silence asks GitHub", { skip: !jq }, () => {
  const none = { code: 0, result: "result=none" };
  assert.deepEqual(ask([]), none);
  assert.deepEqual(ask(null), none);
  assert.deepEqual(ask([{ id: 1, app: LATEM, status: "queued" }]), none);
  assert.deepEqual(ask([done(1, "success", 15368)]), none);
  assert.deepEqual(ask([done(1, "success")]), { code: 0, result: "result=passed" });
  assert.deepEqual(ask([done(1, "failure")]), { code: 1, result: "" });
  assert.deepEqual(ask([done(2, "success"), done(1, "failure")]), {
    code: 0,
    result: "result=passed",
  });
});
