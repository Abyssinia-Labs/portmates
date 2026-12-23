const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
const http2 = require("node:http2");
const really = require("./really.cjs");

const port = Number(process.argv[2]);
const other = Number(process.argv[3]);
const socket = process.argv[4];
const privatePort = Number(process.argv[5]);

/** Listens, notes where, closes: one at a time, since they all get the same port. */
function listen(server, args, withCallback = true) {
  return new Promise((resolve) => {
    let called = !withCallback;
    const all = withCallback ? [...args, () => (called = true)] : args;
    server.on("error", (error) => resolve(error.code));
    server.on("listening", () =>
      setImmediate(() => {
        const at = server.address();
        const result =
          typeof at === "string" ? at : { ...really(server), reported: at.port, called };
        server.close(() => resolve(result));
      }),
    );
    if (server.listen(...all) !== server) resolve("listen didn't return the server");
  });
}

(async () => {
  const forms = {
    "port only": [port],
    "string port": [String(port)],
    "port and host": [port, "0.0.0.0"],
    "port and IPv6 host": [port, "::"],
    "port and localhost": [port, "localhost"],
    "port and backlog": [port, 10],
    "port, host and backlog": [port, "::1", 10],
    "port and undefined host": [port, undefined, undefined],
    options: [{ port }],
    "options with a string port": [{ port: String(port) }],
    "options with host": [{ port, host: "::", ipv6Only: true, exclusive: true }],
    "options and backlog": [{ port, backlog: 5 }],
    "frozen options": [Object.freeze({ port, host: "localhost" })],
    "inherited options": [Object.create({ port, host: "localhost" })],
  };
  const results = {};
  for (const [name, args] of Object.entries(forms)) {
    results[name] = await listen(net.createServer(), args);
  }
  results["no callback"] = await listen(net.createServer(), [port], false);
  results.http = await listen(http.createServer(), [port]);
  results.https = await listen(https.createServer(), [port]);
  results.http2 = await listen(http2.createServer(), [port]);
  results["http2 secure"] = await listen(http2.createSecureServer(), [port]);

  results.private = {};
  for (const [name, args] of Object.entries({
    "port only": [privatePort],
    "string port": [String(privatePort)],
    localhost: [privatePort, "localhost"],
    "::1": [privatePort, "::1"],
    "every interface": [{ port: privatePort, host: "::" }],
    "options without host": [{ port: privatePort }],
  })) {
    results.private[name] = await listen(net.createServer(), args);
  }

  const reused = net.createServer();
  const portAfter = async (...args) => {
    await new Promise((resolve) => reused.listen(...args, resolve));
    return reused.address().port;
  };
  results.reused = [await portAfter(port)];
  try {
    reused.listen(other);
  } catch {
    results.reused.push(reused.address().port);
  }
  await new Promise((resolve) => reused.close(resolve));
  results.reused.push(reused.address(), await portAfter(other));
  await new Promise((resolve) => reused.close(resolve));

  const place = ({ address, port }) => ({ address, port });
  const mine = { port, host: "::", ipv6Only: true };
  await listen(net.createServer(), [mine]);
  let badPort;
  try {
    net.createServer().listen(70000);
  } catch (error) {
    badPort = error.code;
  }
  results.untouched = {
    "another port": place(await listen(net.createServer(), [other])),
    "another port and host": place(await listen(net.createServer(), [other, "127.0.0.1"])),
    "port 0 is not the public port": (await listen(net.createServer(), [])).port !== port,
    "socket path": await listen(net.createServer(), [socket]),
    "socket path in options": await listen(net.createServer(), [{ path: socket }]),
    "bad port": badPort,
    "caller's options": mine,
  };
  console.log(JSON.stringify(results));
})();
