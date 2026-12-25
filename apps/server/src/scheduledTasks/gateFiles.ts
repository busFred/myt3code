import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Each name a gate script runs, with the digest of the file it names; null for no such file. */
export type GateFiles = Readonly<Record<string, string | null>>;

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const COMMAND_END = /[;&|(){}`\n]+/;
/** Words a shell passes over on its way to the command that runs. */
const PREFIX = /^(?:!|if|then|elif|else|while|until|do|time|exec|command|env|nohup|\w+=.*)$/;
/** Commands that run a file they are given, so all their words count. */
const RUNS_A_FILE =
  /^(?:\.|source|(?:ba|da|z|k)?sh|node|deno|bun|tsx|python[\d.]*|ruby|perl|php|pwsh|powershell|cmd)(?:\.exe)?$/i;

/** The names `script` runs: the command of each part, and what an interpreter is given. */
export function namesGateRuns(script: string): ReadonlyArray<string> {
  const names = new Set<string>();
  for (const part of script.split(COMMAND_END)) {
    const words = part
      .split(/[\s<>]+/)
      .map((word) => word.replaceAll(/["'$]/g, ""))
      .filter((word) => word !== "");
    const start = words.findIndex((word) => !PREFIX.test(word));
    if (start === -1) continue;
    const command = words[start]!;
    names.add(command);
    if (!RUNS_A_FILE.test(command.split(/[\\/]/).at(-1)!)) continue;
    for (const word of words.slice(start + 1)) if (!word.startsWith("-")) names.add(word);
  }
  return [...names].toSorted();
}

/**
 * What the files a gate script names directly hold now, in `folder` and below it. It does not
 * see what those files run in turn, nor a name the shell works out (`cd sub && ./x`, `npm run x`).
 */
export const readGateFiles = Effect.fn("gateFiles.read")(function* (
  folder: string,
  script: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const files: Record<string, string | null> = {};
  for (const name of namesGateRuns(script)) {
    const file = path.resolve(folder, name);
    const inside = path.relative(folder, file);
    files[name] =
      inside === "" || inside.startsWith("..") || path.isAbsolute(inside)
        ? null
        : yield* Effect.gen(function* () {
            const info = yield* fileSystem.stat(file);
            if (info.type !== "File" || info.size > MAX_FILE_BYTES) return null;
            const contents = yield* fileSystem.readFile(file);
            return Hex.encode(yield* digest.digest(Digest.sha256, contents));
          }).pipe(Effect.orElseSucceed(() => null));
  }
  return files as GateFiles;
});

/** The names whose file is not what it was. Both hold the names of one script. */
export const changedGateFiles = (before: GateFiles, now: GateFiles) =>
  [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(
    (name) => (before[name] ?? null) !== (now[name] ?? null),
  );
