import { homedir } from "node:os";
import { join } from "node:path";

/** Everything Portmates stores, mode 0700. Tests point PORTMATES_HOME at a temp folder. */
export const home = (): string => process.env.PORTMATES_HOME ?? join(homedir(), ".portmates");
export const registryFile = (): string => join(home(), "registry.json");
export const profileDir = (name: string): string => join(home(), "profiles", name);
/** What a project started in the background prints. */
export const outputFile = (name: string): string => join(home(), "output", `${name}.log`);
export const proxyLogFile = (): string => join(home(), "proxy.log");
/** The port hook's copies, one for each version of it. */
export const hookDir = (): string => join(home(), "hook");
/** What was cleaned up and can be brought back, and how the last clean-up of each project went. */
export const cleanUpDir = (): string => join(home(), "clean-up");
