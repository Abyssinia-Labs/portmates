import * as http from "node:http";
import type { Duplex } from "node:stream";
import { type Route, requestHeaders, responseHeaders } from "./headers.ts";
import { brokenReplyPage, sendPage } from "./pages.ts";

/** Projects share localhost's cookies, so requests can carry more than Node's usual 16 KB. */
export const MAX_HEADER_BYTES = 64 * 1024;

// Servers that never close a connection themselves would otherwise look used for good.
// Only a connection without a request on it is closed after that time.
const pooled = new http.Agent({ keepAlive: true, timeout: 10_000 });
const single = new http.Agent({ keepAlive: false });

export interface ForwardEvents {
  /** The reply's headers are in; its body hasn't been read yet. */
  onReply(reply: http.IncomingMessage): void;
  /** The project's server refused the connection. */
  onRefused(): void;
}

/** The start of a request's body, when it had to be read before deciding where it goes. */
export interface ReadBody {
  start: Buffer;
  complete: boolean;
}

/** Passes a request on and its reply back, streaming both. */
export function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: Route,
  path: string,
  events: ForwardEvents,
  body: ReadBody | null = null,
): void {
  const hasBody = Boolean(req.headers["content-length"] ?? req.headers["transfer-encoding"]);
  // A kept connection can close just as it is used again. Only a request that is
  // safe to repeat may take that risk; anything else gets a fresh connection.
  const repeatable = !hasBody && (req.method === "GET" || req.method === "HEAD");
  const headers = requestHeaders(req, route);

  const send = (agent: http.Agent): void => {
    let reply: http.IncomingMessage | null = null;
    const upstream = http.request({
      host: "127.0.0.1",
      port: route.privatePort,
      method: req.method,
      path,
      headers,
      agent,
      maxHeaderSize: MAX_HEADER_BYTES,
    });
    const onGone = (): void => {
      if (!res.writableFinished) upstream.destroy();
    };
    res.on("close", onGone);

    upstream.on("response", (incoming) => {
      reply = incoming;
      passReply(incoming, req, res, route, events);
    });
    // Early hints and the like are optional, and an unsolicited upgrade is no reply.
    upstream.on("upgrade", (_reply, socket) => {
      socket.destroy();
      sendPage(res, brokenReplyPage(route.project));
    });
    upstream.on("error", (error: NodeJS.ErrnoException) => {
      if (reply || res.destroyed) return;
      if (repeatable && upstream.reusedSocket) {
        res.off("close", onGone);
        send(single);
      } else if (error.code === "ECONNREFUSED") events.onRefused();
      else sendPage(res, brokenReplyPage(route.project));
    });

    if (!hasBody) {
      upstream.end();
      return;
    }
    // Whatever the server left unread is still on the browser's connection.
    upstream.on("close", () => {
      req.unpipe(upstream);
      req.resume();
    });
    if (body?.complete) {
      upstream.end(body.start);
    } else {
      if (body) upstream.write(body.start);
      req.pipe(upstream);
    }
  };
  send(repeatable ? pooled : single);
}

function passReply(
  reply: http.IncomingMessage,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: Route,
  events: ForwardEvents,
): void {
  reply.on("error", () => res.destroy());
  // A reply cut short must look cut short to the browser too.
  reply.on("close", () => {
    if (!reply.complete) res.destroy();
  });
  if (res.destroyed) {
    reply.destroy();
    return;
  }
  events.onReply(reply);
  res.sendDate = false;
  res.writeHead(
    reply.statusCode ?? 502,
    reply.statusMessage,
    responseHeaders(reply, route, req.headers.origin),
  );
  // Sends the headers now, not with the first of a body that may take a while.
  // Unlike flushHeaders, this keeps bytes beyond ASCII in them as they are.
  res.write(Buffer.alloc(0));
  reply.pipe(res);
}

/**
 * Passes a WebSocket handshake on. Once the server accepts, the two sockets are
 * joined; until then `res` can still carry an ordinary reply.
 */
export function forwardUpgrade(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  socket: Duplex,
  head: Buffer,
  route: Route,
  path: string,
  events: ForwardEvents,
): void {
  const upstream = http.request({
    host: "127.0.0.1",
    port: route.privatePort,
    method: "GET",
    path,
    headers: [...requestHeaders(req, route), "Connection", "Upgrade", "Upgrade", "websocket"],
    agent: single,
    maxHeaderSize: MAX_HEADER_BYTES,
  });
  let replied = false;
  socket.on("close", () => upstream.destroy());
  upstream.on("response", (reply) => {
    replied = true;
    passReply(reply, req, res, route, events);
  });
  upstream.on("upgrade", (reply, server, serverHead) => {
    replied = true;
    res.detachSocket(socket as Parameters<typeof res.detachSocket>[0]);
    const lines = [`HTTP/1.1 101 ${reply.statusMessage || "Switching Protocols"}`];
    const headers = responseHeaders(reply, route, req.headers.origin);
    headers.push("Connection", "Upgrade", "Upgrade", "websocket");
    for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`);
    socket.write(`${lines.join("\r\n")}\r\n\r\n`, "latin1");
    if (serverHead.length > 0) socket.write(serverHead);
    if (head.length > 0) server.write(head);
    join(socket, server);
    join(server, socket);
  });
  upstream.on("error", (error: NodeJS.ErrnoException) => {
    if (replied || socket.destroyed) return;
    if (error.code === "ECONNREFUSED") events.onRefused();
    else sendPage(res, brokenReplyPage(route.project));
  });
  upstream.end();
}

/** Copies one way, and makes sure that neither socket outlives the other. */
function join(from: Duplex, to: Duplex): void {
  from.pipe(to, { end: false });
  from.on("end", () => to.end(() => to.destroy()));
  from.on("error", () => to.destroy());
  from.on("close", () => {
    if (!from.readableEnded) to.destroy();
  });
}
