import { createHash } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import * as zlib from "node:zlib";
import { isPlainHost } from "./hosts.ts";
import type { Project } from "./projects.ts";

const LIFETIME_MS = 10 * 60_000;
const MAX_LOGINS = 1000;
const MAX_JSON_BYTES = 64 * 1024;

export interface Login {
  name: string;
  dir: string;
  /**
   * The browser was at plain localhost (the default project) when it started
   * this login, so that is where its cookies are and where it must come back.
   */
  plain: boolean;
}

/** Which project started each login, by its `state`. In memory only. */
export class Logins {
  /** Oldest first. Keyed by hash, so entries are small and hold no secret. */
  readonly #entries = new Map<string, { login: Login | null; expires: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  get size(): number {
    return this.#entries.size;
  }

  add(state: string, login: Login): void {
    this.prune();
    const key = hash(state);
    const known = this.#entries.get(key);
    // Two projects using the same state: neither can claim the callback.
    const clash = known && (known.login?.name !== login.name || known.login.dir !== login.dir);
    this.#entries.delete(key);
    this.#entries.set(key, { login: clash ? null : login, expires: this.#now() + LIFETIME_MS });
    if (this.#entries.size > MAX_LOGINS) {
      for (const oldest of this.#entries.keys()) {
        this.#entries.delete(oldest);
        break;
      }
    }
  }

  find(state: string): Login | null {
    this.prune();
    return this.#entries.get(hash(state))?.login ?? null;
  }

  /** A state is good for one callback. */
  use(state: string): void {
    this.#entries.delete(hash(state));
  }

  prune(): void {
    const now = this.#now();
    for (const [key, entry] of this.#entries) {
      if (entry.expires > now) break;
      this.#entries.delete(key);
    }
  }
}

const hash = (state: string): string => createHash("sha256").update(state).digest("base64");

/** The `state` of an authorization URL that will call back to this project's own port. */
export function stateIn(url: string, project: Project): string | null {
  if (!url.includes("redirect_uri") || !/^https?:/i.test(url)) return null;
  try {
    const query = new URL(url).searchParams;
    const [state, ...otherStates] = query.getAll("state");
    const [redirect, ...otherRedirects] = query.getAll("redirect_uri");
    if (!state || !redirect || otherStates.length > 0 || otherRedirects.length > 0) return null;
    const { protocol, hostname, port } = new URL(redirect);
    const comesBack =
      protocol === "http:" && isPlainHost(hostname) && project.ports.has(Number(port));
    return comesBack ? state : null;
  } catch {
    return null;
  }
}

/**
 * Watches a reply go by and reports the login URLs in it. It only looks at
 * chunks that are on their way to the browser anyway, and works on them once
 * the last one has been passed on, so the reply is neither held nor changed.
 */
export function watchForLogins(reply: IncomingMessage, onUrl: (url: string) => void): void {
  const { headers } = reply;
  if (headers.location) onUrl(headers.location);
  if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(headers["content-type"] ?? "")) return;
  if (Number(headers["content-length"] ?? 0) > MAX_JSON_BYTES) return;

  let chunks: Buffer[] = [];
  let size = 0;
  const collect = (chunk: Buffer): void => {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      chunks = [];
      reply.off("data", collect);
      reply.off("end", finish);
    } else {
      chunks.push(chunk);
    }
  };
  // Runs before the event loop reads anything new, so before the callback can arrive.
  const finish = (): void => {
    setImmediate(() => {
      for (const url of urlsInJson(Buffer.concat(chunks), headers)) onUrl(url);
    });
  };
  reply.on("data", collect);
  reply.on("end", finish);
}

function urlsInJson(body: Buffer, headers: IncomingHttpHeaders): string[] {
  const urls: string[] = [];
  try {
    const text = decompress(body, headers["content-encoding"]).toString("utf8");
    if (!text.includes("redirect_uri")) return urls;
    const pending: unknown[] = [JSON.parse(text)];
    while (pending.length > 0) {
      const value = pending.pop();
      if (typeof value === "string") urls.push(value);
      else if (typeof value === "object" && value !== null) {
        for (const child of Object.values(value)) pending.push(child);
      }
    }
  } catch {
    // Not JSON after all, too big once decompressed, or an encoding we don't know.
  }
  return urls;
}

function decompress(body: Buffer, encoding = "identity"): Buffer {
  const limit = { maxOutputLength: MAX_JSON_BYTES };
  switch (encoding.trim().toLowerCase()) {
    case "identity":
      return body;
    case "gzip":
    case "x-gzip":
      return zlib.gunzipSync(body, limit);
    case "deflate":
      return zlib.inflateSync(body, limit);
    case "br":
      return zlib.brotliDecompressSync(body, limit);
    case "zstd":
      return zlib.zstdDecompressSync(body, limit);
    default:
      throw new Error("unknown encoding");
  }
}

/** The query (and form fields) of a provider's reply, or null if this isn't one. */
export function callbackParams(path: string, form: string): URLSearchParams | null {
  const start = path.indexOf("?");
  const query = start === -1 ? "" : path.slice(start + 1);
  if (!query && !form) return null;
  const params = new URLSearchParams(query);
  for (const [key, value] of new URLSearchParams(form)) params.append(key, value);
  return params.has("state") && (params.has("code") || params.has("error")) ? params : null;
}
