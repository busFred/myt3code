/** Which files T3 Code saved last, so that sending a repository can tell them from other changes. */
// oxlint-disable effecttsgo/node-builtin-import -- a link must be told from the file it leads to, which Effect's FileSystem cannot do
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const MAX_EDITS = 2_000;
const MAX_HASHED_BYTES = 100 * 1024 * 1024;
const decodeEdits = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

export const sha256 = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

/** Names what is at a path now: a file's contents, where a link leads, or that nothing is there. */
export async function contentId(target: string): Promise<string> {
  try {
    const entry = await NodeFSP.lstat(target);
    if (entry.isSymbolicLink()) return `link:${sha256(await NodeFSP.readlink(target))}`;
    if (!entry.isFile()) return "other";
    if (entry.size > MAX_HASHED_BYTES) return `large:${entry.size}:${entry.mtimeMs}`;
    const kind = (entry.mode & 0o111) === 0 ? "file" : "program";
    return `${kind}:${sha256(await NodeFSP.readFile(target))}`;
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "deleted";
    throw cause;
  }
}

export class SkillEdits extends Context.Service<
  SkillEdits,
  {
    /** What each file held after its last save, by path. */
    readonly all: Effect.Effect<ReadonlyMap<string, string>>;
    /** Notes what is at `path` now as saved here. Losing a note only leaves a file unticked. */
    readonly saved: (path: string, id?: string) => Effect.Effect<void>;
    readonly forget: (paths: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("t3/agentFiles/SkillEdits") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const filePath = path.join(config.stateDir, "skill-edits.json");
  const changes = yield* Semaphore.make(1);

  const all = fileSystem.readFileString(filePath).pipe(
    Effect.map(decodeEdits),
    Effect.orElseSucceed(() => Option.none<Readonly<Record<string, string>>>()),
    Effect.map((edits) => new Map(Object.entries(Option.getOrElse(edits, () => ({}))))),
  );
  const change = (update: (edits: Map<string, string>) => void) =>
    changes.withPermits(1)(
      all.pipe(
        Effect.tap((edits) => Effect.sync(() => update(edits))),
        Effect.flatMap((edits) =>
          writeFileStringAtomically({
            filePath,
            contents: JSON.stringify(Object.fromEntries([...edits].slice(-MAX_EDITS))),
          }),
        ),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.ignoreCause({ log: "Warn", message: "skill-edits.save-failed" }),
      ),
    );

  return SkillEdits.of({
    all,
    saved: Effect.fn("SkillEdits.saved")(function* (target, id) {
      const current = id ?? (yield* Effect.promise(() => contentId(target).catch(() => null)));
      if (current === null) return;
      yield* change((edits) => {
        edits.delete(target);
        edits.set(target, current);
      });
    }),
    forget: Effect.fn("SkillEdits.forget")(function* (paths) {
      yield* change((edits) => {
        for (const target of paths) edits.delete(target);
      });
    }),
  });
});

export const layer = Layer.effect(SkillEdits, make);
