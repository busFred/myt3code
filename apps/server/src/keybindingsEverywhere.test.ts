import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { syncKeybindingsFile } from "./keybindingsEverywhere.ts";

it.layer(NodeServices.layer)("syncKeybindingsFile", (it) => {
  it.effect("never replaces a machine's own keys that there was no room to save", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const entries = {
        "shortcut.linux.chat.new": {
          value: [{ key: "f6" }],
          setAt: "1970-01-01T00:00:00.000Z",
          base: null,
        },
      };
      const rule = { key: "alt+m", command: "chat.new" } as const;
      const written: unknown[] = [];
      const sync = syncKeybindingsFile({
        everywhere: {
          os: "linux",
          read: Effect.succeed({ machineId: "here", entries, isNew: false }),
          save: () => Effect.succeed(entries),
        },
        syncedPath: `${directory}/synced.json`,
        base: { preset: "t3", profile: undefined },
        load: Effect.succeed([{ value: rule, rule, own: false }]),
        write: (next) => Effect.sync(() => void written.push(next)),
        migrated: false,
      });
      yield* sync;
      yield* sync;
      assert.deepEqual(written, []);
    }),
  );
});
