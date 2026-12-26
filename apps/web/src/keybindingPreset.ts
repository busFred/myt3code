import type { ServerConfig } from "@t3tools/contracts/server";
import { baseKeybindings, type KeybindingBase } from "@t3tools/shared/keybindingPresets";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";

/** What the machine's shortcuts start from. An older server knows only T3 Code's own. */
export function keybindingBase(
  config: Partial<Pick<ServerConfig, "settings" | "environment">>,
): KeybindingBase {
  const { settings, environment } = config;
  if (!settings || environment?.capabilities.keybindingPresets !== true)
    return { preset: "t3", profile: undefined };
  return {
    preset: settings.keybindingPreset,
    profile: settings.keybindingProfiles[environment.platform.os],
  };
}

/** The shortcuts the machine starts from, before the user's own changes. */
export const presetShortcuts = (config: Parameters<typeof keybindingBase>[0]) =>
  compileResolvedKeybindingsConfig(baseKeybindings(keybindingBase(config)));
