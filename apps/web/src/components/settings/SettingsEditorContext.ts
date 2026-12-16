import { useContext, createContext } from "react";

export const SettingsEditorCategory = createContext<string | null>(null);

export function useSettingsEditor() {
  return useContext(SettingsEditorCategory) !== null;
}
