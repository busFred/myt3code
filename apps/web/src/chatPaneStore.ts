import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  chatPanes,
  EMPTY_CHAT_PANE_LAYOUT,
  lastFocusedChatTab,
  migrateV1ChatPaneLayout,
  migrateV2ChatPaneLayout,
  normalizeChatPaneLayout,
  rememberFocusedChat,
  type ChatPaneLayout,
} from "./chatPaneLayout.logic";
import { resolveStorage, type StateStorage } from "./lib/storage";
import { useThreadPopoutStore } from "./threadPopoutStore";
import { PANE_STORAGE_KEY, readSavedPaneLayout, setPaneDraftOwners } from "./paneDrafts";

function persistedLayout(value: unknown) {
  return value && typeof value === "object" && "layout" in value ? value.layout : undefined;
}

function paneStorage(): StateStorage {
  const storage = resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
  return {
    ...storage,
    getItem(name) {
      const saved = readSavedPaneLayout(storage);
      if (saved === null || saved.version === 3) return saved?.value ?? null;
      let layout = EMPTY_CHAT_PANE_LAYOUT;
      try {
        const parsed: unknown = JSON.parse(saved.value);
        const old =
          parsed && typeof parsed === "object" && "state" in parsed
            ? persistedLayout(parsed.state)
            : undefined;
        layout = saved.version === 2 ? migrateV2ChatPaneLayout(old) : migrateV1ChatPaneLayout(old);
      } catch {
        // Persist the empty layout so a corrupt old entry is only read once.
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

function retainPaneDrafts() {
  const { layout } = useChatPaneStore.getState();
  setPaneDraftOwners([
    ...chatPanes(layout.root).flatMap((pane) => pane.tabs),
    // A tool in its own window has no tab until the window closes.
    ...useThreadPopoutStore
      .getState()
      .popouts.filter(({ tool }) => tool !== null)
      .map(({ threadRef }) => ({ kind: "tool" as const, threadRef })),
  ]);
}
retainPaneDrafts();
useChatPaneStore.subscribe(retainPaneDrafts);
useThreadPopoutStore.subscribe((state, previous) => {
  if (state.popouts !== previous.popouts) retainPaneDrafts();
});

export function updateChatPaneLayout(update: (layout: ChatPaneLayout) => ChatPaneLayout) {
  const { layout } = useChatPaneStore.getState();
  const next = rememberFocusedChat(update(layout));
  if (next !== layout) useChatPaneStore.setState({ layout: next });
}

/** The chat the user used last, also while a tool tab or an empty group has focus. */
export function readLastFocusedChat() {
  return lastFocusedChatTab(useChatPaneStore.getState().layout);
}
