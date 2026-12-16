import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  chatPanes,
  EMPTY_CHAT_PANE_LAYOUT,
  migrateChatPaneLayout,
  normalizeChatPaneLayout,
  type ChatPaneLayout,
} from "./chatPaneLayout.logic";
import { resolveStorage, type StateStorage } from "./lib/storage";
import { PANE_STORAGE_KEY, LEGACY_PANE_STORAGE_KEY, setPaneDraftIds } from "./paneDrafts";

function persistedLayout(value: unknown) {
  return value && typeof value === "object" && "layout" in value ? value.layout : undefined;
}

function paneStorage(): StateStorage {
  const storage = resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
  return {
    ...storage,
    getItem(name) {
      const current = storage.getItem(name);
      if (current !== null) return current;
      const legacy = storage.getItem(LEGACY_PANE_STORAGE_KEY);
      if (typeof legacy !== "string") return null;
      let layout = EMPTY_CHAT_PANE_LAYOUT;
      try {
        const parsed: unknown = JSON.parse(legacy);
        layout = migrateChatPaneLayout(
          parsed && typeof parsed === "object" && "state" in parsed
            ? persistedLayout(parsed.state)
            : undefined,
        );
      } catch {
        // Persist the empty layout so a corrupt v1 entry is only read once.
      }
      const migrated = JSON.stringify({ state: { layout }, version: 0 });
      storage.setItem(name, migrated);
      return migrated;
    },
  };
}

export const useChatPaneStore = create<{ layout: ChatPaneLayout }>()(
  persist(() => ({ layout: EMPTY_CHAT_PANE_LAYOUT }), {
    name: PANE_STORAGE_KEY,
    storage: createJSONStorage(paneStorage),
    merge: (persisted) => ({ layout: normalizeChatPaneLayout(persistedLayout(persisted)) }),
  }),
);

function retainPaneDrafts({ layout }: { layout: ChatPaneLayout }) {
  const ids = new Set<string>();
  for (const { tabs } of chatPanes(layout.root)) {
    for (const tab of tabs) {
      if (tab.kind === "draft") ids.add(tab.draftId);
    }
  }
  setPaneDraftIds(ids);
}
retainPaneDrafts(useChatPaneStore.getState());
useChatPaneStore.subscribe(retainPaneDrafts);

export function updateChatPaneLayout(update: (layout: ChatPaneLayout) => ChatPaneLayout) {
  const { layout } = useChatPaneStore.getState();
  const next = update(layout);
  if (next !== layout) useChatPaneStore.setState({ layout: next });
}
