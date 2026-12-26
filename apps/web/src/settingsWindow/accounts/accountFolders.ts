import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import type { AccountRow } from "./accountRows";
import { accountConfig } from "./useAccountOnMachines";

const STANDARD_FOLDERS: Partial<Record<string, string>> = {
  claudeAgent: "~/.claude",
  codex: "~/.codex",
};

/** `name`, or "name 2" and so on while an account already has it. */
export function freeName(name: string, taken: ReadonlyArray<string>): string {
  let candidate = name;
  for (let next = 2; taken.includes(candidate); next += 1) candidate = `${name} ${next}`;
  return candidate;
}

/** `~/.claude_work` for a Claude account named "Work". */
export function suggestedFolder(driver: ProviderDriverKind, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${STANDARD_FOLDERS[driver] ?? ""}_${slug || "account"}`;
}

const samePath = (path: string) => path.trim().replace(/[/\\]+$/, "");

/** Two accounts in one folder would share one sign-in, and signing in to one replaces the other. */
export function ownFolderProblem(
  driver: ProviderDriverKind,
  key: "homePath" | "shadowHomePath",
  folder: string,
  accounts: ReadonlyArray<AccountRow>,
): "empty" | { readonly usedBy: string } | null {
  const wanted = samePath(folder);
  if (wanted === "") return "empty";
  const standard = STANDARD_FOLDERS[driver];
  for (const { driver: other, instance, instanceId } of accounts) {
    if (other !== driver) continue;
    const saved = accountConfig(instance);
    const folders = [saved[key], saved.homePath].filter(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    const used = folders.length > 0 ? folders : standard ? [standard] : [];
    if (used.some((path) => samePath(path) === wanted)) {
      return { usedBy: instance.displayName?.trim() || instanceId };
    }
  }
  return standard === wanted ? { usedBy: standard } : null;
}
