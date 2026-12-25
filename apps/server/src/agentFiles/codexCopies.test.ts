// oxlint-disable effecttsgo/node-builtin-import -- ends the server between two moves of a folder
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { digestOrNull, findCodexCopy, replaceCodexCopy } from "./codexCopies.ts";

it("leaves no plugin without a copy when the server ends while it puts the old one back", async () => {
  const home = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "codex-copies-")),
  );
  try {
    const folder = NodePath.join(home, ".agents", "skills", "alpha");
    const source = NodePath.join(home, "source");
    for (const [place, text] of [
      [folder, "old"],
      [source, "new"],
    ] as const) {
      await NodeFSP.mkdir(place, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(place, "SKILL.md"), text);
    }
    const copy = (await findCodexCopy(home, "alpha"))!;
    const known = new Set([(await digestOrNull(folder, "codex"))!]);

    let intoPlace = 0;
    await new Promise<void>((onEnd) => {
      const rename: typeof NodeFSP.rename = async (from, to) => {
        if (to !== folder) return NodeFSP.rename(from, to);
        intoPlace += 1;
        if (intoPlace === 2) {
          onEnd();
          return new Promise(() => {});
        }
        await NodeFSP.rename(from, to);
        // A program writes to the new copy at once, so it doesn't read back right.
        await NodeFSP.writeFile(NodePath.join(folder, "touched"), "");
      };
      void replaceCodexCopy(copy, source, known, 1, rename);
    });
    assert.isNull(await NodeFSP.stat(folder).catch(() => null));
    assert.isNotNull(await findCodexCopy(home, "alpha"));
    assert.strictEqual(await NodeFSP.readFile(NodePath.join(folder, "SKILL.md"), "utf8"), "old");
  } finally {
    await NodeFSP.rm(home, { recursive: true });
  }
});
