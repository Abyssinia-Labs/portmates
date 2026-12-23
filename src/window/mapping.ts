import type { Checkout, PortMapping } from "../types.ts";
import { PortmatesError } from "../types.ts";

/**
 * The --host-resolver-rules for a checkout, in a fixed order so that two
 * mappings are the same exactly when their text is. The page keeps the real
 * origin http://localhost:<public port>.
 */
export function hostRules(ports: PortMapping[]): string {
  return [...ports]
    .sort((a, b) => a.publicPort - b.publicPort)
    .map((p) => `MAP localhost:${port(p.publicPort)} 127.0.0.1:${port(p.privatePort)}`)
    .join(",");
}

/** The address to open, which always stays on the project's own origin. */
export function projectUrl(checkout: Checkout, path: string): string {
  const main = checkout.ports[0];
  if (!main) {
    throw new PortmatesError(
      `${checkout.name} has no ports. Start it once with \`portmates run\`, then open it again.`,
    );
  }
  const base = new URL(`http://localhost:${port(main.publicPort)}`);
  // Parsing decides, since browsers read "//host" and "/\host" as other sites.
  const url = path.startsWith("/") && URL.canParse(path, base) ? new URL(path, base) : null;
  // The path itself is left out of the message: it can hold codes or tokens.
  if (!url || url.origin !== base.origin || url.username || url.password) {
    throw new PortmatesError(
      `That path would leave ${base.origin}. Use one that starts with a single "/", such as /login.`,
    );
  }
  return url.href;
}

function port(value: number): number {
  if (Number.isInteger(value) && value >= 1 && value <= 65535) return value;
  throw new PortmatesError(
    "The project's record holds a port that is not valid. Run `portmates forget` for it, then start it again.",
  );
}
