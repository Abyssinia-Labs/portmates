// Whether the net methods are Node's own, and what the hook left on globalThis.
const net = require("node:net");

const methods = () => [net.Server.prototype.listen, net.Socket.prototype.connect];
const before = methods();
if (process.argv[2]) require(process.argv[2]);
const after = methods();

console.log(
  JSON.stringify({
    native: before.every((method) => /normalizeArgs/.test(method)),
    same: before.every((method, index) => method === after[index]),
    keys: Object.getOwnPropertySymbols(globalThis)
      .map(String)
      .filter((key) => key.includes("portmates")),
  }),
);
