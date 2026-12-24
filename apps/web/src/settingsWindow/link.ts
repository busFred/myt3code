// Loaded with the app, unlike the registry and the pages: types only from there.
import type { SettingsPageId } from "./registry";

export const SETTINGS_WINDOW_PATH = "/settings-window";

export function isSettingsWindowPath(pathname: string): boolean {
  return pathname === SETTINGS_WINDOW_PATH || pathname.startsWith(`${SETTINGS_WINDOW_PATH}/`);
}

/** A sub-screen of a page: which one, and what it is about, such as a machine's id. */
export interface SettingsScreenRef {
  readonly name: string;
  readonly item?: string | undefined;
}

export interface SettingsWindowTarget {
  readonly page: SettingsPageId;
  readonly screens?: readonly SettingsScreenRef[];
  /** The setting to scroll to and mark. */
  readonly setting?: string | undefined;
}

export interface SettingsWindowSearch {
  readonly screen?: string;
  /** Only at `/settings-window/link`: the link to a former settings page to follow. */
  readonly from?: string;
}

export function validateSettingsWindowSearch(
  search: Record<string, unknown>,
): SettingsWindowSearch {
  const { screen, from } = search;
  return {
    ...(typeof screen === "string" && screen !== "" ? { screen } : {}),
    ...(typeof from === "string" && from !== "" ? { from } : {}),
  };
}

export function parseSettingsScreens(value: string | undefined): readonly SettingsScreenRef[] {
  if (!value) return [];
  return value.split("/").map((part) => {
    const [name = "", item] = part.split(":");
    return item === undefined ? { name } : { name, item: decodeScreenItem(item) };
  });
}

function decodeScreenItem(item: string): string {
  try {
    return decodeURIComponent(item);
  } catch {
    return item;
  }
}

function formatSettingsScreens(screens: readonly SettingsScreenRef[]): string | undefined {
  if (screens.length === 0) return undefined;
  return screens
    .map(({ name, item }) => (item === undefined ? name : `${name}:${encodeURIComponent(item)}`))
    .join("/");
}

/** The link of a place in the settings window, for the router. */
export function settingsWindowLink(target: SettingsWindowTarget) {
  const screen = formatSettingsScreens(target.screens ?? []);
  return {
    to: "/settings-window/$page",
    params: { page: target.page },
    search: screen === undefined ? {} : { screen },
    hash: target.setting ?? "",
  } as const;
}
