import type { IncomingMessage } from "node:http";

/** Who a request is addressed to, judged by its Host header alone. */
export type Target = { kind: "named"; name: string } | { kind: "plain" } | { kind: "portmates" };

/** Reserved in the registry, so no project can have it. */
const OWN_NAME = "portmates";
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PLAIN_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isProjectName = (name: string): boolean => LABEL.test(name) && name !== OWN_NAME;
export const isPlainHost = (hostname: string): boolean => PLAIN_HOSTS.has(hostname);
export const plainOrigin = (port: number): string => `http://localhost:${port}`;
export const namedOrigin = (name: string, port: number): string =>
  `http://${name}.localhost:${port}`;

/**
 * Null for anything that isn't exactly one of our addresses. Apps check Host to
 * stop other sites from reaching them (DNS rebinding), and rewriting Host takes
 * that check away from them, so this is the one that has to hold.
 */
export function targetOf(req: IncomingMessage, port: number): Target | null {
  let host: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]?.toLowerCase() !== "host") continue;
    if (host !== undefined) return null;
    host = req.rawHeaders[i + 1];
  }
  const suffix = `:${port}`;
  if (!host?.endsWith(suffix)) return null;
  const hostname = host.slice(0, -suffix.length);
  if (isPlainHost(hostname)) return { kind: "plain" };
  if (!hostname.endsWith(".localhost")) return null;
  const name = hostname.slice(0, -".localhost".length);
  if (name === OWN_NAME) return { kind: "portmates" };
  return isProjectName(name) ? { kind: "named", name } : null;
}

/**
 * The request's path and query, safe to put after an origin in a header or a
 * link. Null for forms that name a host themselves ("GET http://evil/").
 */
export function pathOf(req: IncomingMessage): string | null {
  const url = req.url ?? "";
  if (!url.startsWith("/")) return null;
  // Node hands over raw bytes as latin1 characters.
  return url.replace(
    /[^\x21-\x7e]/g,
    (char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}
