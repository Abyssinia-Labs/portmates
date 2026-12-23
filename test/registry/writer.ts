// Run by registry.test.ts in several processes at once.
import { openRegistry } from "../../src/registry.ts";

const [shared = "", ...own] = process.argv.slice(2);
const registry = openRegistry();
await registry.ensure(shared);
for (const dir of own) {
  const { name } = await registry.ensure(dir);
  await registry.setRun(name, { pid: process.pid, startedAt: Date.now() });
  await registry.setRun(name, null);
}
