// Takes free ports as a test file does, and keeps them until its input ends. Every process
// that runs this gets the same "random" numbers.
let seed = Number(process.argv[2]);
Math.random = () => {
  seed = (seed * 16_807) % 2_147_483_647;
  return seed / 2_147_483_647;
};
const { freePort } = await import("../helpers.ts");

const ports: number[] = [];
while (ports.length < 5) ports.push(await freePort());
console.log(JSON.stringify(ports));
process.stdin.resume();
