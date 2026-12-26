/**
 * Measures the time the proxy adds to a request: node test/proxy/bench.ts
 * Not a test, since timings depend on what else the machine is doing.
 */
import { once } from "node:events";
import * as http from "node:http";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import * as zlib from "node:zlib";
import { ProxyServer } from "../../src/proxy/server.ts";
import { FakeRegistry, freePort, isRunning } from "./helpers.ts";

const ROUNDS = 3000;
const JSON_BODY = JSON.stringify({ items: Array.from({ length: 200 }, (_, id) => ({ id })) });

if (isMainThread) await measure();
else if (workerData.app) serveApp(workerData.app);
else await serveProxy(workerData.proxy, workerData.to);

function serveApp(port: number): void {
  const zipped = zlib.gzipSync(JSON_BODY);
  http
    .createServer((req, res) => {
      if (req.url === "/json") res.setHeader("Content-Type", "application/json").end(JSON_BODY);
      else if (req.url === "/gzip") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
        res.end(zipped);
      } else req.resume().on("end", () => res.end("ok"));
    })
    .listen(port, "127.0.0.1", () => parentPort?.postMessage("up"));
}

async function serveProxy(port: number, privatePort: number): Promise<void> {
  const registry = new FakeRegistry();
  registry.state = {
    version: 1,
    defaultName: "bakery",
    plainLocalhost: [{ port, name: "bakery" }],
    checkouts: [
      {
        name: "bakery",
        dir: "/projects/bakery",
        ports: [{ app: "web", publicPort: port, privatePort }],
        run: { pid: process.pid, startedAt: Date.now() },
      },
    ],
  };
  await new ProxyServer({ registry, isRunning }).sync();
  parentPort?.postMessage("up");
}

async function measure(): Promise<void> {
  const [app, proxy] = [await freePort(), await freePort()];
  for (const workerData of [{ app }, { proxy, to: app }]) {
    await once(new Worker(new URL(import.meta.url), { workerData }), "message");
  }
  const agent = new http.Agent({ keepAlive: true });
  const time = async (port: number, host: string, method: string, path: string) => {
    const start = performance.now();
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method,
      agent,
      headers: { Host: `${host}:${port}` },
    });
    req.end(method === "POST" ? "a=1" : undefined);
    const [res] = (await once(req, "response")) as [http.IncomingMessage];
    res.resume();
    await once(res, "end");
    return performance.now() - start;
  };

  const cases: [string, string, string, string][] = [
    ["GET, named", "bakery.localhost", "GET", "/"],
    ["GET, plain localhost", "localhost", "GET", "/"],
    ["GET, JSON", "bakery.localhost", "GET", "/json"],
    ["GET, gzipped JSON", "bakery.localhost", "GET", "/gzip"],
    ["POST, named", "bakery.localhost", "POST", "/"],
  ];
  for (const [what, host, method, path] of cases) {
    const direct: number[] = [];
    const proxied: number[] = [];
    // Taking turns, so that both see the same moments of a busy machine.
    for (let i = 0; i < ROUNDS + 500; i++) {
      const one = await time(app, "localhost", method, path);
      const other = await time(proxy, host, method, path);
      if (i < 500) continue;
      direct.push(one);
      proxied.push(other);
    }
    const added = (share: number) => (at(proxied, share) - at(direct, share)).toFixed(3);
    console.log(
      `${what.padEnd(22)} adds ${added(0.5)} ms (median), ${added(0.95)} ms (95th percentile)`,
    );
  }
  process.exit(0);
}

function at(times: number[], share: number): number {
  return times.sort((a, b) => a - b)[Math.floor(times.length * share)] ?? Number.NaN;
}
