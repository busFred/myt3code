import { createContext, type ReactNode, useContext } from "react";

export const SettingsEditorCategory = createContext<string | null>(null);

export function useSettingsEditor() {
  return useContext(SettingsEditorCategory) !== null;
}

/** The parts of a `SettingsRow` the settings window draws as a row of its own. */
export interface SettingsRowParts {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly control?: ReactNode;
  readonly managed?: string | undefined;
  readonly children?: ReactNode;
}

/** Set by the settings window, so parts reused from the settings pages look like its rows. */
export const SettingsRowLook = createContext<((row: SettingsRowParts) => ReactNode) | null>(null);
