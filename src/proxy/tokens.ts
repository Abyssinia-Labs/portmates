import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const LIFETIME_MS = 60 * 60_000;

/**
 * What a page's button sends along, to show that it was that page's button. Each is good once,
 * for an hour, and only for what it was made for. Nothing is kept for one that is only given
 * out, so asking for many pages can't push out those of others. All of it is in memory only.
 */
export class Tokens {
  readonly #key = randomBytes(32);
  /** By nonce, until when they would have been good. */
  readonly #used = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  make(about: string): string {
    const nonce = randomBytes(16).toString("base64url");
    const until = String(this.#now() + LIFETIME_MS);
    return [until, nonce, this.#sign(until, nonce, about)].join(".");
  }

  /** Whether it is good for this. It isn't any more afterwards. */
  use(token: string, about: string): boolean {
    const [until = "", nonce = "", signature = "", ...rest] = token.split(".");
    const given = Buffer.from(signature);
    const right = Buffer.from(this.#sign(until, nonce, about));
    if (rest.length > 0 || given.length !== right.length || !timingSafeEqual(given, right)) {
      return false;
    }
    const now = this.#now();
    for (const [other, expires] of this.#used) if (expires <= now) this.#used.delete(other);
    if (Number(until) <= now || this.#used.has(nonce)) return false;
    this.#used.set(nonce, Number(until));
    return true;
  }

  #sign(until: string, nonce: string, about: string): string {
    return createHmac("sha256", this.#key).update(`${until}.${nonce}.${about}`).digest("base64url");
  }
}
