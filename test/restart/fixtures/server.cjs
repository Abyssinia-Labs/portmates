// A web server on the port in argv[2] that answers with the text in argv[3] and its pid. With a
// file `broken` in its folder it fails, and with a file `hold` it only ends once that is gone.
const { appendFileSync, existsSync } = require("node:fs");
const { text: readText } = require("node:stream/consumers");

const [port, text] = process.argv.slice(2);
if (existsSync("broken")) {
  console.error('error: Cannot find module "./routes/boards"');
  process.exit(1);
}
const server = require("node:http").createServer(async (request, response) => {
  response.end(`${text} ${process.pid} ${request.method} ${await readText(request)}`);
});
server.listen(Number(port), () => console.log(`${text} ${process.pid}`));
process.on("SIGTERM", () => {
  appendFileSync("asked", `${process.pid}\n`);
  setInterval(() => existsSync("hold") || process.exit(), 10);
});
