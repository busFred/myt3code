import { useSettingsEditor } from "./SettingsEditorContext";

export const ITEM_ROW_CLASSNAME = "first:rounded-t-xl last:rounded-b-xl px-3 py-3 sm:px-4";

export const ITEM_ROW_INNER_CLASSNAME =
  "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between";

const nativeRow = {
  container: ITEM_ROW_CLASSNAME,
  identity: "min-w-0 flex-1 space-y-1",
  title: "text-sm font-medium text-foreground",
};

const editorRow = {
  container: "px-3 py-0.5 sm:px-4",
  identity: "flex min-w-0 flex-1 flex-wrap items-center gap-x-2",
  title: "text-(length:--settings-row-text-size) font-semibold",
};

export function useItemRowClasses() {
  return useSettingsEditor() ? editorRow : nativeRow;
}
