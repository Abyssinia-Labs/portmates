// Starts a project in the background, as another program than the test. With
// "stay" it then goes on, like the dashboard does.
const { module, checkout, start, stay } = JSON.parse(process.argv[2] as string);
const { startInBackground } = (await import(
  module ?? "../../../src/background.ts"
)) as typeof import("../../../src/background.ts");

await startInBackground(checkout, start);
console.log(`started ${process.pid}`);
if (stay) setInterval(() => {}, 1000);
