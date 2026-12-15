import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  EMPTY_CHAT_PANE_LAYOUT,
  migrateChatPaneLayout,
  normalizeChatPaneLayout,
  type ChatPaneLayout,
} from "./chatPaneLayout.logic";
import { resolveStorage, type StateStorage } from "./lib/storage";

const STORAGE_KEY = "t3code:chat-panes:v2";
const LEGACY_KEY = "t3code:chat-panes:v1";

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
      const legacy = storage.getItem(LEGACY_KEY);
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
    name: STORAGE_KEY,
    storage: createJSONStorage(paneStorage),
    merge: (persisted) => ({ layout: normalizeChatPaneLayout(persistedLayout(persisted)) }),
  }),
);

export function updateChatPaneLayout(update: (layout: ChatPaneLayout) => ChatPaneLayout) {
  const { layout } = useChatPaneStore.getState();
  const next = update(layout);
  if (next !== layout) useChatPaneStore.setState({ layout: next });
}
