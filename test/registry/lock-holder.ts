// Run by registry.test.ts: takes the registry's lock inside a change and never finishes it.
import { constants, openSync } from "node:fs";
import { registryFile } from "../../src/paths.ts";

const O_EXLOCK = 0x20;
openSync(`${registryFile()}.lock`, constants.O_RDWR | constants.O_CREAT | O_EXLOCK, 0o600);
process.stdout.write("held");
setInterval(() => {}, 1000);
