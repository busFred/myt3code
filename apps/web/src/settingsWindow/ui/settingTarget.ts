import type { SettingDefinition } from "../registry/types";
import { useSettingsWindowLocation } from "../location";

const PULSE_CLASS = "settings-search-target-pulse";

/** Scrolls to and marks a row when the window was opened on its setting. */
export function useSettingTarget(
  setting: SettingDefinition | undefined,
  anchor: string | undefined,
) {
  const { setting: target } = useSettingsWindowLocation();
  const ids: readonly (string | undefined)[] = [anchor, setting?.id, ...(setting?.replaces ?? [])];
  const isTarget = target !== null && ids.includes(target);
  return (row: HTMLDivElement | null) => {
    if (row === null || !isTarget) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    row.focus({ preventScroll: true });
    if (!reduceMotion) row.classList.add(PULSE_CLASS);
    return () => row.classList.remove(PULSE_CLASS);
  };
}
