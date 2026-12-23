// A web server on the port in argv[2] that answers with the text in argv[3].
const [port, text] = process.argv.slice(2);
const server = require("node:http").createServer((_, response) => response.end(text));
server.listen(Number(port), () => {
  console.log(`${text} ${process.pid}`);
});
