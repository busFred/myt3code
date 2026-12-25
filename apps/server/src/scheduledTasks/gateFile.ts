// oxlint-disable effecttsgo/node-builtin-import -- the guarded read needs O_NONBLOCK, which the
// FileSystem service does not expose: opening a pipe would otherwise hold a thread for good.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const MAX_BYTES = 4 * 1024 * 1024;
const READ_TIMEOUT = "3 seconds";
/** A word no shell changes: nothing quoted, expanded, assigned, or ending the command. */
const PLAIN_WORD = /^[\w.@/:=,+-]+$/;
/** A path below the folder the script runs in, as written. */
const PATH = /^(?:\.\/)?(?!\.\.?(?:\/|$))[\w.][\w.@,+-]*(?:\/(?!\.\.?(?:\/|$))[\w.@,+-]+)*$/;
/** Those that run the file they are given and no other (`bun` and `tsx` may pick another). */
const INTERPRETER = /^(?:(?:ba|da|z|k)?sh|node|python[\d.]*|ruby|perl)$/;

/**
 * The one file `script` runs, when the script is a single plain call of it: `./check.sh --all`,
 * or `python3 check.py state.json`. Null for any other script, whose files nobody can tell from
 * its text. A name without a slash comes from the PATH, and an interpreter reads one without an
 * extension as its own command (`bun test`).
 */
export function gateFile(script: string): string | null {
  const words = script.trim().split(/ +/);
  if (!words.every((word) => PLAIN_WORD.test(word))) return null;
  const [command = "", argument = ""] = words;
  if (command.includes("/")) return PATH.test(command) ? command : null;
  return INTERPRETER.test(command) && PATH.test(argument) && /[/.]/.test(argument)
    ? argument
    : null;
}

const digestOf = async (file: string) => {
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!(await handle.stat()).isFile()) return null;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    // Counted while reading: a file such as `/proc/self/pagemap` says it is empty and never ends.
    for (let total = 0; ;) {
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead === 0) return hash.digest("hex");
      total += bytesRead;
      if (total > MAX_BYTES) return null;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
};

/**
 * What the file `script` runs in `folder` holds now. Null when it runs no single file, or one
 * that is missing, over 4 MB, no regular file, or not read in time. On Windows always null:
 * `cmd.exe` looks in the folder before the PATH and adds extensions, so the name says too little.
 */
export const readGateDigest = Effect.fn("gateFile.readDigest")(function* (
  folder: string,
  script: string,
) {
  const file = gateFile(script);
  if (file === null || (yield* HostProcess.isWindows)) return null;
  const digest = yield* Effect.promise(() => digestOf(`${folder}/${file}`).catch(() => null)).pipe(
    Effect.timeoutOption(READ_TIMEOUT),
  );
  return Option.getOrNull(digest);
});
