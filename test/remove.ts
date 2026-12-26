import { rm } from "node:fs/promises";

/**
 * Deletes a folder that a browser or a server may still be writing its last files to.
 * Not rmSync: in Node 22 its retries don't delete files that came since the first try.
 */
export const removeFolder = (dir: string): Promise<void> =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
