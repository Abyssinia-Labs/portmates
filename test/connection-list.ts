import { execFileSync } from "node:child_process";

/**
 * Why a test can't read the kernel's list of connections, or false when it can. macOS 27 gives
 * some background services an empty one: a check that latem runs, for example. netstat is asked,
 * and not Portmates' own code, so that a mistake in that code still fails its tests.
 */
export const listIsHidden: string | false = /^tcp/m.test(
  execFileSync("/usr/sbin/netstat", ["-an", "-p", "tcp"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }),
)
  ? false
  : "macOS hides the list of connections from this process";
