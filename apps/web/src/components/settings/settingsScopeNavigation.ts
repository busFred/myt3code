import {
  notFound,
  redirect,
  type ParsedLocation,
  type SearchMiddleware,
} from "@tanstack/react-router";

import { validateSettingsScopeSearch, type SettingsScopeSearch } from "./settingsScope";
import { settingsWindowHref } from "../../settingsWindow/openSettings";

export function validateSettingsRouteSearch(raw: Record<string, unknown>) {
  const scope = validateSettingsScopeSearch(raw);
  if (
    typeof raw.environmentId === "string" &&
    raw.environmentId.trim().length > 0 &&
    scope.machine === undefined &&
    scope.project === undefined
  ) {
    return { ...scope, machine: raw.environmentId };
  }
  return scope;
}

const SCOPE_KEYS = [
  "project",
  "machine",
  "checkout",
] as const satisfies readonly (keyof SettingsScopeSearch)[];
const TARGET_INPUT_KEYS = [...SCOPE_KEYS, "environmentId"];

export const retainSettingsScope: SearchMiddleware<SettingsScopeSearch> = ({ search, next }) => {
  const result = next(search);
  if (TARGET_INPUT_KEYS.some((key) => Object.hasOwn(result, key))) return result;
  const previousScope = Object.fromEntries(
    SCOPE_KEYS.filter((key) => search[key] !== undefined).map((key) => [key, search[key]]),
  );
  return { ...previousScope, ...result };
};

export function redirectSettingsEntry({
  location,
  preload = false,
}: {
  location: ParsedLocation;
  preload?: boolean;
}) {
  // A preload ignores a redirect's `href` and comes back here without end, freezing the page. These
  // pages open in another window, so there is nothing to load ahead: this ends the preload quietly.
  if (preload) throw notFound();
  const pathname = location.pathname.replace(/\/+$/, "");
  // The settings window replaced these pages; an address that still names one leads there.
  throw redirect({
    href: pathname === "/settings/archived" ? "/archive" : settingsWindowHref(location.href),
    replace: true,
  });
}
