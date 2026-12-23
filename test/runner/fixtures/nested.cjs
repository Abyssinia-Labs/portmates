// Listens on the same port in a worker thread, a child process and a cluster worker.
const { fork } = require("node:child_process");
const cluster = require("node:cluster");
const { once } = require("node:events");
const { Worker, parentPort } = require("node:worker_threads");

const really = require("./really.cjs");
const report = (port) => (parentPort ? parentPort.postMessage(port) : process.send(port));

if (parentPort || process.send) {
  const server = require("node:http").createServer();
  server.listen(Number(process.argv[2]), () => {
    const { port } = really(server);
    server.close(() => report(port));
  });
} else {
  (async () => {
    const argv = [process.argv[2]];
    const results = {};
    const answer = async (name, started) => {
      [results[name]] = await once(started, "message");
      await (name === "worker" ? started.terminate() : started.disconnect());
    };
    await answer("worker", new Worker(__filename, { argv }));
    await answer("child", fork(__filename, argv));
    cluster.setupPrimary({ args: argv });
    await answer("cluster", cluster.fork());
    console.log(JSON.stringify(results));
  })();
}
