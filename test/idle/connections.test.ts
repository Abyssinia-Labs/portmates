import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import {
  type AddressInfo,
  connect,
  createServer,
  type Socket as NetSocket,
  type Server,
} from "node:net";
import { type TestContext, test } from "node:test";
import {
  ESTABLISHED,
  LISTEN,
  type Look,
  parseLook,
  readSockets,
  type Socket,
} from "../../src/idle/connections.ts";
import { canConnect } from "../../src/listeners.ts";
import { listIsHidden } from "../connection-list.ts";

async function listen(t: TestContext, server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

async function look(port: number): Promise<Look> {
  const found = await readSockets(new Set([port]));
  assert.ok(found, "the kernel's list has the expected layout");
  return found;
}

/** Closing takes the kernel an instant. */
async function lookUntil(
  port: number,
  isIt: (socket: Socket, index: number, all: Socket[]) => boolean,
): Promise<{ found: Socket; sockets: Socket[] }> {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    const { sockets } = await look(port);
    const found = sockets.find(isIt);
    if (found) return { found, sockets };
  }
  throw new Error("The kernel's list never had it.");
}

const curl = async (port: number, ...args: string[]): Promise<number> => {
  const child = spawn("/usr/bin/curl", ["-s", ...args, `http://127.0.0.1:${port}/`]);
  child.stdout.resume();
  await once(child, "close");
  return child.pid as number;
};

test("a curl that has ended is still there, with its pid and what it sent", {
  skip: listIsHidden,
}, async (t) => {
  const port = await listen(
    t,
    createHttpServer((_, res) => res.end("hello")),
  );
  const pid = await curl(port);
  const { found, sockets } = await lookUntil(port, ({ remotePort }) => remotePort === port);
  assert.equal(found.pid, pid);
  assert.ok(found.sent > 40 && found.received > 100, JSON.stringify(found));
  assert.ok(sockets.some(({ state, localPort }) => state === LISTEN && localPort === port));
});

test("a request to a server that closes first is still there too", {
  skip: listIsHidden,
}, async (t) => {
  const answer = (socket: NetSocket) => socket.once("data", () => socket.end("hello"));
  const port = await listen(t, createServer(answer));
  const socket = connect(port, "127.0.0.1").resume();
  await once(socket, "connect");
  const clientPort = socket.localPort;
  socket.write("GET / HTTP/1.0\r\n\r\n");
  await once(socket, "close");
  // Only the end that closed first stays.
  const isLeft = ({ localPort, remotePort }: Socket, _: number, all: Socket[]) =>
    localPort === port &&
    remotePort === clientPort &&
    !all.some((other) => other.remotePort === port);
  const { found } = await lookUntil(port, isLeft);
  assert.ok(found.sent === 5 && found.received > 18, JSON.stringify(found));
});

test("Portmates' own check of a port leaves nothing but the closing packet", {
  skip: listIsHidden,
}, async (t) => {
  const port = await listen(
    t,
    createServer((socket) => socket.resume()),
  );
  assert.equal(await canConnect(port, "127.0.0.1"), true);
  const { found } = await lookUntil(port, ({ remotePort }) => remotePort === port);
  assert.equal(found.sent, 0);
  assert.ok(found.received <= 72, JSON.stringify(found));
});

test("both ends of an open connection are there", { skip: listIsHidden }, async (t) => {
  const port = await listen(
    t,
    createServer((socket) => socket.resume()),
  );
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  await once(socket, "connect");
  // The same port number can also belong to a connection from another address of this Mac.
  const isOpen = ({ state, localPort, remotePort }: Socket) =>
    state === ESTABLISHED && [localPort, remotePort].includes(socket.localPort as number);
  const { sockets } = await lookUntil(port, isOpen);
  const open = sockets.filter(isOpen);
  assert.equal(open.length, 2);
  assert.ok(open.every(({ pid }) => pid === process.pid));
});

test("closed connections stay for as long as the kernel says", async (t) => {
  const { lingerMs, wake } = await look(await listen(t, createServer()));
  const msl = execFileSync("/usr/sbin/sysctl", ["-n", "net.inet.tcp.msl"], { encoding: "utf8" });
  assert.equal(lingerMs, 2 * Number(msl));
  assert.match(wake, /^[0-9a-f]{32}$/);
});

test("a list with another layout is no answer, instead of a wrong one", {
  skip: listIsHidden,
}, async (t) => {
  const port = await listen(t, createServer());
  const names = ["net.inet.tcp.msl", "kern.waketime", "net.inet.tcp.pcblist_n"];
  const answer = execFileSync("/usr/sbin/sysctl", ["-b", ...names], {
    maxBuffer: 256 * 1024 * 1024,
  });
  const ports = new Set([port]);
  assert.ok(parseLook(answer, ports));

  const changed = (edit: (copy: Buffer) => void): Buffer => {
    const copy = Buffer.from(answer);
    edit(copy);
    return copy;
  };
  const first = 20 + answer.readUInt32LE(20);
  const wrong = {
    empty: Buffer.alloc(0),
    "only the settings": answer.subarray(0, 20),
    "cut short": answer.subarray(0, answer.length - 100),
    "without the end": answer.subarray(0, answer.length - answer.readUInt32LE(20)),
    "another kind first": changed((copy) => copy.writeUInt32LE(0x99, first + 4)),
    "a shorter part": changed((copy) => copy.writeUInt32LE(16, first)),
    "a part of length 0": changed((copy) => copy.writeUInt32LE(0, first)),
    "a part longer than the list": changed((copy) => copy.writeUInt32LE(0xffffffff, first)),
  };
  for (const [what, list] of Object.entries(wrong))
    assert.equal(parseLook(list, ports), null, what);
});
