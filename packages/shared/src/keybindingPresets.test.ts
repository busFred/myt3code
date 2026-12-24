import { expect, it } from "vite-plus/test";

import {
  applyKeybindingPreset,
  baseKeybindings,
  sameKeybindingRules,
  type SavedKeybinding,
} from "./keybindingPresets.ts";
import {
  compileResolvedKeybindingRule,
  DEFAULT_KEYBINDINGS,
  mergeWithDefaultKeybindings,
  compileResolvedKeybindingsConfig,
  extractKeybindingOverrides,
} from "./keybindings.ts";

const vscode = { preset: "vscode", profile: undefined } as const;
const fresh: SavedKeybinding[] = DEFAULT_KEYBINDINGS.map((rule) => ({ rule }));
const keysOf = (
  saved: SavedKeybinding[],
  base: Parameters<typeof baseKeybindings>[0],
  command: string,
) =>
  applyKeybindingPreset(saved, base)
    .filter((rule) => rule.command === command && rule.when !== "false")
    .map(({ key }) => key);

it("puts the preset under the user's own changes, whichever preset they switch to", () => {
  expect(keysOf(fresh, vscode, "commandPalette.toggle").at(-1)).toBe("mod+shift+p");
  expect(keysOf(fresh, vscode, "thread.pin")).toEqual([]);

  const saved: SavedKeybinding[] = [
    ...fresh.filter(
      ({ rule }) => rule.command !== "terminal.toggle" && rule.command !== "thread.pin",
    ),
    { rule: { key: "f7", command: "terminal.toggle" } },
    // Chosen over the VS Code preset, though it is T3 Code's default.
    ...fresh
      .filter(({ rule }) => rule.command === "thread.pin")
      .map((entry) => ({ ...entry, own: true })),
    { rule: { key: "mod+alt+x", command: "script.test.run" } },
  ];
  const profile = {
    preset: "profile",
    profile: [{ key: "f8", command: "sidebar.toggle" }],
  } as const;
  for (const base of [vscode, { ...vscode, preset: "t3" as const }, profile]) {
    expect(keysOf(saved, base, "terminal.toggle")).toEqual(["f7"]);
    expect(keysOf(saved, base, "thread.pin")).toEqual(["mod+shift+p"]);
    expect(keysOf(saved, base, "script.test.run")).toEqual(["mod+alt+x"]);
  }
  // A key both use goes to the user's command, as the last rule for a key wins.
  const rules = applyKeybindingPreset(saved, vscode);
  expect(rules.findLast(({ key }) => key === "mod+shift+p")?.command).toBe("thread.pin");
  expect(keysOf(saved, profile, "sidebar.toggle")).toEqual(["f8"]);

  // An older default counts as a change, and must not move in front of the rule it gave way to.
  const old = fresh.map((entry) =>
    entry.rule.command === "thread.jump.1" ? { rule: { ...entry.rule, when: "isDesktop" } } : entry,
  );
  for (const base of [vscode, profile]) {
    const last = applyKeybindingPreset(old, base).findLast(({ key }) => key === "mod+1");
    expect(last?.command).toBe("modelPicker.jump.1");
  }
});

it("has only valid VS Code rules, which reach a client as overrides", () => {
  const rules = baseKeybindings(vscode);
  expect(rules.filter((rule) => compileResolvedKeybindingRule(rule) === null)).toEqual([]);
  const resolved = compileResolvedKeybindingsConfig(rules);
  const overrides = extractKeybindingOverrides(resolved);
  expect(overrides.length).toBeLessThan(resolved.length / 2);
  expect(mergeWithDefaultKeybindings(overrides)).toHaveLength(resolved.length);
  expect(sameKeybindingRules(rules, DEFAULT_KEYBINDINGS)).toBe(false);
});
