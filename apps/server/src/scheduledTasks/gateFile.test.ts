// oxlint-disable effecttsgo/node-builtin-import -- needs a named pipe and a sparse file
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { gateFile, readGateDigest } from "./gateFile.ts";

it.each([
  ["./check.sh", "./check.sh"],
  ["scripts/check --quiet a=b", "scripts/check"],
  ["python3 check.py state.json", "check.py"],
  ["sh ./check", "./check"],
  // Another command, or another folder, by the time the file runs.
  ["cd sub && ./check.sh", null],
  ["./check.sh; ./other.sh", null],
  ["./check.sh | sh", null],
  ["./check.sh > out", null],
  // What the shell makes of these is not what they say.
  ["'./check.sh'", null],
  ["./check\\ .sh", null],
  ["$DIR/check.sh", null],
  ["~/check.sh", null],
  ["./*.sh", null],
  ["./check.sh $(rm x)", null],
  ["A=./x ls", null],
  // Outside the folder, from the PATH, or the interpreter's own option or command.
  ["../check.sh", null],
  ["./a/../../check.sh", null],
  ["/tmp/check.sh", null],
  ["check.sh", null],
  [". lib.sh", null],
  ["node --require ./a.js ./b.js", null],
  ["bun test ./a.js", null],
  ["python3 -m check", null],
])("%s runs the file %s", (script, file) => {
  expect(gateFile(script)).toBe(file);
});

it.effect("reads one regular file, and only so much", () =>
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "win32") return;
    const folder = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gate-file-"))),
      (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true })),
    );
    const at = (name: string) => NodePath.join(folder, name);
    NodeFS.writeFileSync(at("small"), "a");
    NodeFS.writeFileSync(at("limit"), "");
    NodeFS.truncateSync(at("limit"), 4 * 1024 * 1024);
    NodeFS.writeFileSync(at("large"), "");
    NodeFS.truncateSync(at("large"), 4 * 1024 * 1024 + 1);
    NodeFS.mkdirSync(at("folder"));
    NodeChildProcess.execFileSync("mkfifo", [at("pipe")]);
    const digest = (name: string) => readGateDigest(folder, `./${name}`);
    expect(yield* digest("small")).toMatch(/^[0-9a-f]{64}$/);
    expect(yield* digest("limit")).toMatch(/^[0-9a-f]{64}$/);
    for (const name of ["large", "folder", "pipe", "missing"]) {
      expect(yield* digest(name), name).toBeNull();
    }
    // There the name does not tell which file runs.
    const onWindows = digest("small").pipe(Effect.provideService(HostProcess.Platform, "win32"));
    expect(yield* onWindows).toBeNull();
    if (platform !== "linux") return;
    // Says it is empty, and goes on for gigabytes.
    NodeFS.symlinkSync("/proc/self/pagemap", at("endless"));
    expect(yield* digest("endless")).toBeNull();
  }).pipe(Effect.scoped),
);
