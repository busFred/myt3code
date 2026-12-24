import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- spies on the launcher's own Promise-based fs calls.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- spies on the launcher's own Promise-based fs calls.
import * as NodeFSP from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import { serviceChildProgram } from "./serviceLauncher.ts";

// Pass-through mocks make the fs namespaces spyable, to fail a locked copy on demand.
vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof NodeFS>()) }));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFSP>()),
}));

it.layer(NodeServices.layer)("Windows service listener path", (it) => {
  it.effect(
    "keeps the Windows listener path through a locked upgrade, rollback and reinstall",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const runtime = path.join(root, "runtime");
        const first = path.join(runtime, "versions", "1.0.0");
        const current = path.join(runtime, "current");
        const program = path.join(current, "t3.exe");
        const activate = (version: string) =>
          Effect.promise(() => serviceChildProgram(root, version, "win32"));
        for (const version of ["1.0.0", "1.1.0"]) {
          const dir = path.join(runtime, "versions", version);
          yield* fs.makeDirectory(path.join(dir, "client"), { recursive: true });
          yield* fs.writeFileString(path.join(dir, "t3.exe"), version);
          yield* fs.writeFileString(path.join(dir, "client", "index.html"), version);
        }
        for (const platform of ["darwin", "linux"] as const) {
          assert.equal(
            yield* Effect.promise(() => serviceChildProgram(root, "1.0.0", platform)),
            path.join(first, "t3"),
          );
        }
        assert.isFalse(yield* fs.exists(current));
        assert.equal(yield* activate("1.0.0"), program);
        const streams = vi.spyOn(NodeFS, "createReadStream");
        try {
          assert.equal(yield* activate("1.0.0"), program);
          assert.equal(streams.mock.calls.length, 0);
          yield* fs.utimes(program, 0, 0);
          yield* activate("1.0.0");
          yield* activate("1.0.0");
          assert.equal(streams.mock.calls.length, 2);
        } finally {
          streams.mockRestore();
        }
        const remove = vi
          .spyOn(NodeFSP, "rm")
          .mockRejectedValueOnce(Object.assign(new Error("locked"), { code: "EPERM" }));
        const rename = vi
          .spyOn(NodeFSP, "rename")
          .mockRejectedValueOnce(Object.assign(new Error("locked"), { code: "EBUSY" }));
        try {
          assert.equal(yield* activate("1.1.0"), program);
          assert.equal(rename.mock.calls.length, 3);
          assert.deepEqual(
            remove.mock.calls.slice(0, 2).map(([dir]) => dir),
            [current + ".next", current + ".next"],
          );
        } finally {
          remove.mockRestore();
          rename.mockRestore();
        }
        assert.equal(yield* fs.readFileString(program), "1.1.0");
        assert.equal(yield* activate("1.0.0"), program);
        assert.equal(yield* fs.readFileString(program), "1.0.0");
        assert.equal(yield* fs.readFileString(path.join(current, "client", "index.html")), "1.0.0");
        yield* fs.rename(first, first + ".old");
        yield* fs.makeDirectory(first);
        yield* fs.writeFileString(path.join(first, "t3.exe"), "1.0.0");
        assert.equal(yield* activate("1.0.0"), program);
        assert.isFalse(yield* fs.exists(path.join(current, "client")));
        yield* fs.writeFileString(program, "wrong");
        yield* fs.utimes(program, 0, 0);
        yield* activate("1.0.0");
        assert.equal(yield* fs.readFileString(program), "1.0.0");
      }),
  );

  it.effect("serves from versions while the stable path stays locked, then returns to it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const runtime = path.join(root, "runtime");
      const program = path.join(runtime, "current", "t3.exe");
      const versioned = (version: string) => path.join(runtime, "versions", version, "t3.exe");
      const log: string[] = [];
      const activate = (version: string) =>
        Effect.promise(() => serviceChildProgram(root, version, "win32", (line) => log.push(line)));
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* fs.makeDirectory(path.dirname(versioned(version)), { recursive: true });
        yield* fs.writeFileString(versioned(version), version);
      }
      yield* activate("1.0.0");

      const { rename } = yield* Effect.promise(() =>
        vi.importActual<typeof NodeFSP>("node:fs/promises"),
      );
      const locked = vi
        .spyOn(NodeFSP, "rename")
        .mockImplementation((from, to) =>
          String(from) === path.dirname(program)
            ? Promise.reject(Object.assign(new Error("locked"), { code: "EBUSY" }))
            : rename(from, to),
        );
      try {
        assert.equal(yield* activate("1.1.0"), versioned("1.1.0"));
      } finally {
        locked.mockRestore();
      }
      assert.equal(log.length, 1);
      assert.include(log[0], "still in use (EBUSY)");
      assert.equal(yield* fs.readFileString(program), "1.0.0");
      assert.deepEqual((yield* fs.readDirectory(runtime)).toSorted(), ["current", "versions"]);

      assert.equal(yield* activate("1.1.0"), program);
      assert.equal(yield* fs.readFileString(program), "1.1.0");
      assert.equal(log.length, 1);
    }),
  );
});
