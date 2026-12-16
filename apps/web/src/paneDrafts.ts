import { resolveStorage } from "./lib/storage";

export const PANE_STORAGE_KEY = "t3code:chat-panes:v2";
export const LEGACY_PANE_STORAGE_KEY = "t3code:chat-panes:v1";

let draftIds: ReadonlySet<string> | undefined;

export function setPaneDraftIds(ids: ReadonlySet<string>) {
  draftIds = ids;
}

// A native window can persist drafts before the pane store loads. Keep drafts referenced by
// either saved layout until the hydrated store takes over, even when their composer is empty.
export function paneDraftIds() {
  if (draftIds) return draftIds;
  const ids = new Set<string>();
  const storage = resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
  const saved = storage.getItem(PANE_STORAGE_KEY) ?? storage.getItem(LEGACY_PANE_STORAGE_KEY);
  if (typeof saved === "string") {
    try {
      JSON.parse(saved, (_, value: unknown) => {
        if (
          value &&
          typeof value === "object" &&
          "kind" in value &&
          value.kind === "draft" &&
          "draftId" in value &&
          typeof value.draftId === "string"
        )
          ids.add(value.draftId);
        return value;
      });
    } catch {
      ids.clear();
    }
  }
  draftIds = ids;
  return ids;
}
