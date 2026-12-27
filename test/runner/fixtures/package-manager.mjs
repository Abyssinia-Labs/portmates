#!/usr/bin/env node
// Stands in for bun, npm and the like, so that no test needs the network. What it does is in
// the file `installs` in the folder it runs in; what it was given goes to `installed.log`.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const how = existsSync("installs") ? readFileSync("installs", "utf8").trim() : "well";
const { PORT = null, NODE_OPTIONS = null } = process.env;
const own = Object.keys(process.env).filter((name) => name.startsWith("PORTMATES_"));
const command = [basename(process.argv[1]), ...process.argv.slice(2)].join(" ");
const found = existsSync("node_modules");
const about = { command, PORT, NODE_OPTIONS, own, found, pid: process.pid };
appendFileSync("installed.log", `${JSON.stringify(about)}\n`);

if (how === "outdated") {
  console.error("error: lockfile had changes, but lockfile is frozen");
  process.exit(1);
}
mkdirSync("node_modules/half", { recursive: true });
console.log("Resolving a secret-token package");
if (how === "badly") {
  console.error("error: no connection");
  process.exit(1);
}
if (how === "forever") {
  // One that goes on after its parent, and one that also left its group.
  for (const detached of [false, true]) {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached,
      stdio: "ignore",
    });
    console.log(`started ${child.pid}`);
  }
  await delay(600_000);
}
// "waits": until the test makes the file `go`.
while (how === "waits" && !existsSync("go")) await delay(15);
mkdirSync("node_modules/vite", { recursive: true });
console.log("2 packages installed");
