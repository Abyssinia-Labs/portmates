#!/usr/bin/env node
// Import nothing else here: Node loads all of it before it runs a line, and what an older
// Node can't load would end in an error that says nothing about Node.
import { nodeProblem } from "./node-version.ts";

const problem = nodeProblem();
if (problem === null) {
  await import("./program.ts");
} else {
  console.error(problem);
  process.exitCode = 1;
}
