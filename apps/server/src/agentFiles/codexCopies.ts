/**
 * Codex has no plugins from Claude's marketplaces, so the user keeps plain copies of them in
 * `~/.agents/skills`. A copy is only ever called one, or replaced, because its files say so.
 */
// oxlint-disable effecttsgo/node-builtin-import -- links must be told from what they lead to, and folders swapped by renaming, which Effect's FileSystem cannot do
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

const MAX_FILES = 5_000;
const MAX_BYTES = 200 * 1024 * 1024;
const HOLDER = ".t3-code-skill-copies";
const NEW_FOLDER = "new";
/** Names the moved-out folder for as long as nothing is in its place yet. */
const SWAPPING = "swapping";

// What programs leave in a folder by using it.
const LEFT_BY_USE = new Set(["__pycache__", ".DS_Store"]);
// What Claude adds to its own copy of a plugin.
const ADDED_BY_CLAUDE = new Set([".in_use", ".orphaned_at", "node_modules"]);

type Keeper = "claude" | "codex";

const errorCode = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;
const lstatOrNull = (target: string) =>
  NodeFSP.lstat(target).catch((cause: unknown) => {
    if (errorCode(cause) === "ENOENT") return null;
    throw cause;
  });

/** Windows checkouts can end their lines another way; that is not an edit. */
const withPlainLines = (data: Buffer) =>
  data.includes(0) || !data.includes("\r\n")
    ? data
    : Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");

/**
 * Names the files of a plugin folder, however they got there. Null when it holds something a copy
 * can't, such as a repository of its own, a link that leads out, or too much.
 */
async function pluginDigest(folder: string, keeper: Keeper): Promise<string | null> {
  const lines: Array<string> = [];
  let bytes = 0;
  const visit = async (directory: string, prefix: string): Promise<boolean> => {
    for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
      const { name } = entry;
      if (LEFT_BY_USE.has(name)) continue;
      if (prefix === "" && keeper === "claude" && ADDED_BY_CLAUDE.has(name)) continue;
      // The file a repository inside another one has there; a folder would be a clone.
      if (prefix === "" && name === ".git" && entry.isFile()) continue;
      const target = NodePath.join(directory, name);
      const relative = prefix + name;
      if (name.toLowerCase() === ".git" || lines.length >= MAX_FILES) return false;
      if (entry.isDirectory()) {
        if (!(await visit(target, `${relative}/`))) return false;
      } else if (entry.isSymbolicLink()) {
        const to = await NodeFSP.readlink(target);
        const inside = NodePath.relative(folder, NodePath.resolve(directory, to));
        if (NodePath.isAbsolute(to) || inside === ".." || inside.startsWith(`..${NodePath.sep}`)) {
          return false;
        }
        lines.push(JSON.stringify([relative, "link", to.replaceAll("\\", "/")]));
      } else if (entry.isFile()) {
        const data = await NodeFSP.readFile(target);
        bytes += data.length;
        if (bytes > MAX_BYTES) return false;
        const hash = NodeCrypto.createHash("sha256").update(withPlainLines(data)).digest("hex");
        lines.push(JSON.stringify([relative, "file", hash]));
      } else return false;
    }
    return true;
  };
  if (!(await visit(folder, "")) || lines.length === 0) return null;
  return NodeCrypto.createHash("sha256").update(lines.toSorted().join("\n")).digest("hex");
}

export const digestOrNull = (folder: string, keeper: Keeper) =>
  pluginDigest(folder, keeper).catch(() => null);

const copyPlugin = (from: string, to: string) =>
  NodeFSP.cp(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    errorOnExist: true,
    force: false,
    filter: (child) => {
      const name = NodePath.basename(child);
      const atTop = NodePath.dirname(child) === from;
      return !(LEFT_BY_USE.has(name) || (atTop && (name === ".git" || ADDED_BY_CLAUDE.has(name))));
    },
  });

const LOCKED = new Set(["EBUSY", "EPERM", "EACCES"]);
const LOCKED_TRIES = 20;

/** Windows refuses to move a folder while a program has a file of it open. */
async function move(from: string, to: string, rename = NodeFSP.rename) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await rename(from, to);
    } catch (cause) {
      if (tries >= LOCKED_TRIES || !LOCKED.has(errorCode(cause) ?? "")) throw cause;
      await NodeTimersPromises.setTimeout(100);
    }
  }
}

const removeFolder = (folder: string) =>
  NodeFSP.rm(folder, { recursive: true, force: true, maxRetries: 3 });

interface Places {
  /** Codex's copy. */
  readonly copy: string;
  /** Beside the skills folder, so nothing reads it as skills and a move stays on one disk. */
  readonly holder: string;
}

/** Null when there is no skills folder. A folder is named by the time it was moved out. */
async function placesOf(home: string, plugin: string): Promise<Places | null> {
  const skills = NodePath.join(home, ".agents", "skills");
  const real = await NodeFSP.realpath(skills).catch(() => null);
  if (real === null) return null;
  return {
    copy: NodePath.join(real, plugin),
    holder: NodePath.join(NodePath.dirname(real), HOLDER, plugin),
  };
}

const oldFolders = async (holder: string) =>
  (await NodeFSP.readdir(holder).catch(() => []))
    .filter((name) => /^\d+$/.test(name))
    .toSorted((left, right) => Number(right) - Number(left));

/**
 * Puts a copy back that was moved out when the server ended before the new one was in place. Without
 * the note the user deleted the copy, and an old one that is kept stays where it is.
 */
async function putBackInterrupted({ copy, holder }: Places) {
  const note = NodePath.join(holder, SWAPPING);
  const old = await NodeFSP.readFile(note, "utf8").catch(() => null);
  if (old === null) return;
  const isMissing = (await lstatOrNull(copy)) === null;
  if (isMissing && (await oldFolders(holder)).includes(old)) {
    await move(NodePath.join(holder, old), copy);
  }
  await NodeFSP.rm(note, { force: true });
}

/** Codex's copy of a plugin; null when it has none, or a link instead of a copy. */
export async function findCodexCopy(home: string, plugin: string) {
  const places = await placesOf(home, plugin);
  if (places === null) return null;
  await putBackInterrupted(places);
  const entry = await lstatOrNull(places.copy);
  if (entry === null) return null;
  return { ...places, isFolder: entry.isDirectory() };
}
export type CodexCopy = NonNullable<Awaited<ReturnType<typeof findCodexCopy>>>;

export type CodexCopyOutcome = "updated" | "current" | "edited" | "busy" | "failed";

/**
 * Makes `copy` equal to `source`, if it is one of the versions in `known`. The old folder is moved
 * out, not deleted, and goes back unless the new one is in its place and reads back right.
 */
export async function replaceCodexCopy(
  copy: CodexCopy,
  source: string,
  known: ReadonlySet<string>,
  nowMillis: number,
  /** A test ends the server in one. */
  rename = NodeFSP.rename,
): Promise<CodexCopyOutcome> {
  if (!copy.isFolder) return "edited";
  const before = await digestOrNull(copy.copy, "codex");
  const wanted = await digestOrNull(source, "claude");
  if (wanted === null) return before === null || !known.has(before) ? "edited" : "failed";
  if (before === wanted) return "current";
  if (before === null || !known.has(before)) return "edited";

  const incoming = NodePath.join(copy.holder, NEW_FOLDER);
  await NodeFSP.mkdir(copy.holder, { recursive: true });
  await removeFolder(incoming);
  await copyPlugin(source, incoming);
  if ((await digestOrNull(incoming, "codex")) !== wanted) return "failed";

  const kept = await oldFolders(copy.holder);
  const oldName = String(Math.max(nowMillis, Number(kept[0] ?? 0) + 1));
  const old = NodePath.join(copy.holder, oldName);
  const note = NodePath.join(copy.holder, SWAPPING);
  await NodeFSP.writeFile(note, oldName);
  try {
    await move(copy.copy, old, rename);
  } catch (cause) {
    await NodeFSP.rm(note, { force: true });
    if (LOCKED.has(errorCode(cause) ?? "")) return "busy";
    throw cause;
  }
  let isInPlace = false;
  try {
    // An edit between the first look and the move would be lost with the old folder.
    if ((await digestOrNull(old, "codex")) === before) {
      await move(incoming, copy.copy, rename);
      isInPlace = true;
      if ((await digestOrNull(copy.copy, "codex")) === wanted) {
        // Not before: until then the old one may have to go back, and nothing else would bring it.
        await NodeFSP.rm(note, { force: true });
        for (const name of kept)
          await removeFolder(NodePath.join(copy.holder, name)).catch(() => {});
        return "updated";
      }
    }
  } catch {
    // Falls through to putting the old one back.
  }
  if (isInPlace) await move(copy.copy, incoming, rename);
  await move(old, copy.copy, rename);
  await NodeFSP.rm(note, { force: true });
  return isInPlace ? "failed" : "edited";
}
