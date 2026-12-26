import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { ownFolderProblem } from "./accountFolders";
import type { AccountRow } from "./accountRows";

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const account = (
  driver: ProviderDriverKind,
  id: string,
  config: Record<string, unknown> = {},
): AccountRow => ({
  instanceId: ProviderInstanceId.make(id),
  driver,
  instance: { driver, config },
  enabled: true,
  isDefault: false,
});

// Two accounts in one folder overwrite each other's sign-in.
describe("ownFolderProblem", () => {
  it.each([
    ["a folder of its own", claude, "homePath", "~/.claude_work", null],
    ["the standard folder of the first account", claude, "homePath", "~/.claude/", "claudeAgent"],
    ["the folder of another account", claude, "homePath", "~/.claude_home", "claude_home"],
    ["no folder", claude, "homePath", " ", "empty"],
    ["the home a Codex account shares", codex, "shadowHomePath", "~/.codex", "codex"],
  ] as const)("%s", (_name, driver, key, folder, expected) => {
    const accounts = [
      account(claude, "claudeAgent"),
      account(claude, "claude_home", { homePath: "~/.claude_home" }),
      account(codex, "codex"),
    ];
    const problem = ownFolderProblem(driver, key, folder, accounts);
    expect(problem !== null && typeof problem === "object" ? problem.usedBy : problem).toBe(
      expected,
    );
  });
});
