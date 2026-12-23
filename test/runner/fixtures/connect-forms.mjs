import { once } from "node:events";
import http, { get } from "node:http";
import http2 from "node:http2";
import net, { connect, createConnection } from "node:net";
import { text } from "node:stream/consumers";

const port = Number(process.argv[2]);
const other = Number(process.argv[3]);
const socketPath = process.argv[4];
const privatePort = Number(process.argv[5]);

const answer = (name) =>
  http.createServer((request, response) =>
    response.end(request.url === "/host" ? request.headers.host : name),
  );
const own = answer("own").listen(port);
const onSocket = answer("socket").listen(socketPath);
await Promise.all([once(own, "listening"), once(onSocket, "listening")]);

/** Speaks HTTP by hand over a plain socket. */
async function raw(socket) {
  socket.write("GET / HTTP/1.0\r\n\r\n");
  return (await text(socket)).split("\r\n\r\n")[1];
}
async function request(...args) {
  const [response] = await once(get(...args), "response");
  return text(response);
}
const fetched = async (url) => (await fetch(url)).text();

const results = {
  "net.connect port": await raw(connect(port)),
  "net.connect string port": await raw(connect(String(port))),
  "net.connect port and host": await raw(connect(port, "localhost")),
  "net.connect callback": await new Promise((resolve) => {
    const socket = connect(port, "::1", () => resolve(raw(socket)));
  }),
  "net.createConnection options": await raw(createConnection({ port, host: "127.0.0.1" })),
  "options without host": await raw(connect(Object.freeze({ port }))),
  "IPv6 source address": await raw(connect({ port, host: "::1", localAddress: "::1" })),
  "new Socket().connect": await raw(new net.Socket().connect(port, "LOCALHOST")),
  "http.get url": await request(`http://localhost:${port}/`),
  "http.get options": await request({ port, path: "/" }),
  "http.get without agent": await request({ port, host: "::1", agent: false }),
  "fetch localhost": await fetched(`http://localhost:${port}/`),
  "fetch 127.0.0.1": await fetched(`http://127.0.0.1:${port}/`),
  "fetch ::1": await fetched(`http://[::1]:${port}/`),
  "private port on localhost": await fetched(`http://localhost:${privatePort}/`),
  "private port on ::1": await raw(connect(privatePort, "::1")),
};

// http2 can't talk to the HTTP/1 server, but its socket shows where it went.
const session = http2.connect(`http://localhost:${port}`);
session.on("error", () => {});
const [, sessionSocket] = await once(session, "connect");
results["http2.connect"] = sessionSocket.remotePort === privatePort ? "own" : "elsewhere";
session.destroy();

const lookedUp = new Promise((resolve) => {
  const lookup = (host, _options, callback) => {
    resolve(`looked up ${host}`);
    callback(new Error("no network in tests"));
  };
  const socket = connect({ port, host: "elsewhere.test", lookup });
  socket.on("error", () => {});
});
results.untouched = {
  // By address: for localhost, fetch in Node 18 only tries ::1, with or without the hook.
  "another port": await fetched(`http://127.0.0.1:${other}/`),
  "unix socket": await raw(connect(socketPath)),
  "http over a unix socket": await request({ socketPath, port, path: "/" }),
  "another host": `${await lookedUp}, port ${port}`,
  "Host header": await fetched(`http://localhost:${port}/host`),
};
console.log(JSON.stringify(results));
process.exit();
