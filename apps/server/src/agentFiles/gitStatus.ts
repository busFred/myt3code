/** Reads `git status --porcelain=v2 -z --no-renames`. */
export interface StatusEntry {
  readonly path: string;
  readonly change: "added" | "changed" | "deleted";
  /** A repository inside this one. */
  readonly isRepository: boolean;
  /** What is staged is neither what was committed nor what is in the file. */
  readonly isPartlyStaged: boolean;
}

const REPOSITORY_MODE = "160000";
const NO_FILE = "000000";

/** Null while a merge has conflicts. */
export function parseStatus(output: string): ReadonlyArray<StatusEntry> | null {
  const entries = new Map<string, StatusEntry>();
  for (const line of output.split("\0")) {
    if (line.startsWith("u ")) return null;
    if (line.startsWith("? ")) {
      const path = line.slice(2);
      // A repository of its own that this one doesn't track.
      if (path.endsWith("/")) continue;
      // Taken out of the index, but still there.
      const change = entries.has(path) ? "changed" : "added";
      entries.set(path, { path, change, isRepository: false, isPartlyStaged: false });
      continue;
    }
    const fields = /^1 (\S\S) \S{4} (\d+) \d+ (\d+) \S+ \S+ (.+)$/s.exec(line);
    if (fields === null) continue;
    const [, states = "", inHead, inFolder, path = ""] = fields;
    if (inHead === NO_FILE && inFolder === NO_FILE) continue;
    entries.set(path, {
      path,
      change: inFolder === NO_FILE ? "deleted" : inHead === NO_FILE ? "added" : "changed",
      isRepository: inHead === REPOSITORY_MODE || inFolder === REPOSITORY_MODE,
      isPartlyStaged: !states.includes("."),
    });
  }
  return [...entries.values()];
}
