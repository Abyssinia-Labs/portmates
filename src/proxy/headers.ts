import type { IncomingMessage } from "node:http";
import { namedOrigin, plainOrigin } from "./hosts.ts";
import type { Project } from "./projects.ts";

/** One request's way to a project's server. */
export interface Route {
  project: Project;
  publicPort: number;
  privatePort: number;
  /** Reached by its own name, so addresses are translated; otherwise plain localhost. */
  named: boolean;
}

const HOP_BY_HOP: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The headers to pass on, as pairs, without those meant for this connection only. */
function* endToEnd(message: IncomingMessage): Generator<[name: string, value: string]> {
  const { connection } = message.headers;
  const named =
    connection && !/^(?:keep-alive|close|upgrade)$/i.test(connection)
      ? new Set(connection.split(",").map((token) => token.trim().toLowerCase()))
      : null;
  const raw = message.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i] as string;
    const lower = name.toLowerCase();
    if (!HOP_BY_HOP.has(lower) && !named?.has(lower)) yield [name, raw[i + 1] as string];
  }
}

/** Headers for the project's server, as a flat list that keeps order and repeats. */
export function requestHeaders(req: IncomingMessage, route: Route): string[] {
  const { project, publicPort, named } = route;
  const headers = ["Host", named ? `localhost:${publicPort}` : (req.headers.host ?? "")];
  for (const [name, value] of endToEnd(req)) {
    const lower = name.toLowerCase();
    // Expect was already answered by our own server.
    if (lower === "host" || lower === "content-length" || lower === "expect") continue;
    if (named && lower === "origin") headers.push(name, translateOrigin(value, project));
    else if (named && lower === "referer") {
      const referer = translateReferer(value, project);
      if (referer !== null) headers.push(name, referer);
    } else headers.push(name, value);
  }
  // How the body is framed is ours to say, whatever Connection named above.
  if (req.headers["transfer-encoding"]) headers.push("Transfer-Encoding", "chunked");
  else if (req.headers["content-length"])
    headers.push("Content-Length", req.headers["content-length"]);
  else if (/^(?:POST|PUT|PATCH)$/.test(req.method ?? "")) headers.push("Content-Length", "0");
  return headers;
}

/** Headers for the browser. */
export function responseHeaders(
  reply: IncomingMessage,
  route: Route,
  requestOrigin: string | undefined,
): string[] {
  const headers: string[] = [];
  for (const [name, value] of endToEnd(reply)) {
    const lower = name.toLowerCase();
    if (route.named && lower === "location") {
      headers.push(name, toNamed(value, route.project));
    } else if (route.named && lower === "access-control-allow-origin") {
      // Undoes translateOrigin, or the browser refuses the project's own reply.
      const translated = toNamed(value, route.project);
      headers.push(name, translated === requestOrigin ? translated : value);
    } else headers.push(name, value);
  }
  return headers;
}

function translateOrigin(origin: string, project: Project): string {
  for (const port of project.ports.keys()) {
    if (origin === namedOrigin(project.name, port)) return plainOrigin(port);
    // Whatever page is at plain localhost, it isn't this one: often it is another
    // project. Passed on as it is, the app would take it for its own origin.
    if (origin === plainOrigin(port)) return "null";
  }
  return origin;
}

function translateReferer(referer: string, project: Project): string | null {
  for (const port of project.ports.keys()) {
    const own = rebase(referer, namedOrigin(project.name, port), plainOrigin(port));
    if (own !== null) return own;
    if (rebase(referer, plainOrigin(port), "") !== null) return null;
  }
  return referer;
}

function toNamed(url: string, project: Project): string {
  for (const port of project.ports.keys()) {
    const named = rebase(url, plainOrigin(port), namedOrigin(project.name, port));
    if (named !== null) return named;
  }
  return url;
}

/** Swaps the origin of a URL, or null if it has another one ("http://localhost:3000@evil"). */
function rebase(url: string, from: string, to: string): string | null {
  if (!url.startsWith(from)) return null;
  const rest = url.slice(from.length);
  return rest === "" || /^[/?#]/.test(rest) ? to + rest : null;
}
