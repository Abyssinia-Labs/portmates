import { IDLE_HOURS, PortmatesError, staysOn } from "../types.ts";
import { type Context, joined, printable, UsageError } from "./context.ts";
import { findKnown } from "./start.ts";

/** A quarter of an hour: use is only noted every few minutes. */
const LEAST_HOURS = 0.25;

/** Shows or changes when projects that nobody uses are stopped, for all or for one. */
export async function idle(
  context: Context,
  what: string | undefined,
  name: string | undefined,
): Promise<number> {
  const { registry, out } = context;
  if (what === "keep" || what === "allow") {
    await setKeepOn(context, name, what === "keep");
    return 0;
  }
  if (name !== undefined) {
    throw new UsageError(
      `A project's name only goes with keep or allow: portmates idle keep ${printable(name)}`,
    );
  }
  if (what !== undefined) await registry.setIdleHours(what === "off" ? 0 : hoursFrom(what));

  const { idleHours = IDLE_HOURS, checkouts } = await registry.read();
  const kept = checkouts.filter(staysOn).map((checkout) => checkout.name);
  out(
    idleHours === 0
      ? "Projects that nobody uses are left running."
      : `A project in the background is stopped when nobody has used it for ${spoken(idleHours)}.`,
  );
  if (idleHours > 0 && kept.length > 0) out(`Never stopped for that: ${joined(kept.sort())}.`);
  if (what === undefined) {
    const example = idleHours === 0 ? `portmates idle ${IDLE_HOURS}` : "portmates idle off";
    out(`Change it with \`portmates idle <hours>\` or \`${example}\`.`);
  } else {
    out(SOON);
  }
  return 0;
}

const SOON = "That also counts for the projects that run now, within a few minutes.";

async function setKeepOn(
  context: Context,
  name: string | undefined,
  keepOn: boolean,
): Promise<void> {
  const { registry, out } = context;
  const checkout = await findKnown(context, name);
  if (!checkout) {
    throw new PortmatesError(
      "Portmates doesn't know this folder's project yet. Start it once, with `portmates start`, " +
        "and then run this again.",
    );
  }
  await registry.setKeepOn(checkout.name, keepOn);
  const { idleHours = IDLE_HOURS } = await registry.read();
  if (keepOn) out(`${checkout.name} is never stopped for not being used.`);
  else if (checkout.autostart) {
    out(
      `${checkout.name} still stays on, because it starts when you log in. ` +
        `\`portmates autostart off ${checkout.name}\` undoes that.`,
    );
  } else if (idleHours > 0) {
    out(`${checkout.name} is stopped when nobody has used it for ${spoken(idleHours)}.`);
  } else {
    out(
      `${checkout.name} is treated like the others again. For now no project is stopped for not ` +
        `being used: \`portmates idle ${IDLE_HOURS}\` turns that on.`,
    );
  }
}

function hoursFrom(typed: string): number {
  const hours = /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : Number.NaN;
  if (Number.isFinite(hours) && hours >= LEAST_HOURS) return hours;
  throw new UsageError(
    `"${printable(typed)}" isn't a number of hours from ${LEAST_HOURS}. Examples: ` +
      "`portmates idle 4`, `portmates idle 0.5`. `portmates idle off` leaves projects running.",
  );
}

const spoken = (hours: number): string => (hours === 1 ? "an hour" : `${hours} hours`);
