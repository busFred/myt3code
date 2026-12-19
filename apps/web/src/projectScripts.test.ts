import { shortcutLabelForCommand } from "./keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  commandForProjectScript,
  nextProjectScriptId,
  registerProjectScriptRunner,
  releaseClaimedRoles,
  runThreadProjectScript,
} from "./projectScripts";

describe("projectScripts helpers", () => {
  it.each(["install-javascript-dependencies"])(
    "omits the shortcut for legacy script ID %j without crashing script menus",
    (id) => {
      const commands = ["lint", id, "test"].map(commandForProjectScript);
      expect(commands).toEqual(["script.lint.run", null, "script.test.run"]);
      expect(commands.map((command) => shortcutLabelForCommand([], command))).toEqual([
        null,
        null,
        null,
      ]);
    },
  );

  it("slugifies and dedupes project script ids", () => {
    expect(nextProjectScriptId("Run Tests", [])).toBe("run-tests");
    expect(nextProjectScriptId("Run Tests", ["run-tests"])).toBe("run-tests-2");
    expect(nextProjectScriptId("!!!", [])).toBe("script");
  });

  it("moves the setup and settle roles to the script that claims them", () => {
    const input = {
      name: "Next",
      command: "true",
      icon: "play",
      waitForSetup: false,
      previewUrl: null,
      autoOpenPreview: false,
    } as const;
    const holder = {
      id: "holder",
      name: "Holder",
      command: "true",
      icon: "play" as const,
      runOnWorktreeCreate: true,
      runOnSettle: true,
    };

    expect(
      releaseClaimedRoles(holder, { ...input, runOnWorktreeCreate: false, runOnSettle: true }),
    ).toMatchObject({ runOnWorktreeCreate: true, runOnSettle: false });
    expect(
      releaseClaimedRoles(holder, { ...input, runOnWorktreeCreate: true, runOnSettle: false }),
    ).toMatchObject({ runOnWorktreeCreate: false, runOnSettle: true });
    expect(
      releaseClaimedRoles(holder, { ...input, runOnWorktreeCreate: false, runOnSettle: false }),
    ).toBe(holder);
  });
});

describe("runThreadProjectScript", () => {
  it("runs the script in that thread's newest open chat, and reports when none can", () => {
    const ran: string[] = [];
    const runner = (label: string) =>
      vi.fn((scriptId: string) => (scriptId === "dev" ? () => void ran.push(label) : undefined));
    const older = runner("older");
    const newer = runner("newer");
    const unregisterOlder = registerProjectScriptRunner("env:thread-a", older);
    const unregisterNewer = registerProjectScriptRunner("env:thread-a", newer);
    const unregisterOther = registerProjectScriptRunner("env:thread-b", runner("other"));

    expect(runThreadProjectScript("env:thread-a", "dev")).toBe(true);
    expect(runThreadProjectScript("env:thread-a", "missing")).toBe(false);
    unregisterNewer();
    expect(runThreadProjectScript("env:thread-a", "dev")).toBe(true);
    expect(ran).toEqual(["newer", "older"]);

    unregisterOlder();
    unregisterOther();
    expect(runThreadProjectScript("env:thread-a", "dev")).toBe(false);
  });
});
