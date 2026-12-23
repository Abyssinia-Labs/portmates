// Asks for the end of the leftovers of the run in argv[2], once that is gone. Itself one of them.
import { endLeftovers } from "../../../src/leftovers.ts";
import type { Checkout } from "../../../src/types.ts";
import { FakeRegistry, isAlive, until } from "../helpers.ts";

const [pid = 0, startedAt = 0] = (process.argv[2] as string).split("-").map(Number);
const checkout: Checkout = { name: "bakery", dir: "/", ports: [], run: { pid, startedAt } };
console.log(`asker ${process.pid}`);
await until("the end of the run", () => !isAlive(pid));
const said = await endLeftovers(new FakeRegistry([checkout]), checkout);
console.log(`answer ${said === null ? 0 : 1}`);
