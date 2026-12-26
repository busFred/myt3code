import * as NodeOS from "node:os";

import type * as Electron from "electron";

const GIB = 1024 ** 3;

/** Windows prepared before anyone asked for them. To the user they are not open. */
export const waitingWindows = new WeakSet<Electron.BrowserWindow>();

/**
 * Whether this computer can spare what a hidden page costs, about 200 MB. An 8 GB one reports a
 * little less; macOS counts as free only what nothing has used yet, so its figure says nothing.
 */
export function canPrepareWindows(
  platform: NodeJS.Platform,
  memory = { total: NodeOS.totalmem(), free: NodeOS.freemem() },
): boolean {
  return memory.total >= 7 * GIB && (platform === "darwin" || memory.free >= 2 * GIB);
}
