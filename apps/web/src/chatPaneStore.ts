import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  allPaneTabs,
  closedWorkspaceTabs,
  EMPTY_CHAT_PANE_LAYOUT,
  keepPaneTabsUnique,
  MAIN_PANE_WINDOW,
  migrateV1ChatPaneLayout,
  migrateV2ChatPaneLayout,
  normalizePaneLayouts,
  paneWindowIds,
  rememberFocusedChat,
  rememberFocusedTools,
  savedPaneLayouts,
  setWindowPaneLayout,
  windowPaneLayout,
  type ChatPaneLayout,
  type PaneLayouts,
} from "./chatPaneLayout.logic";
import { resolveStorage, type StateStorage } from "./lib/storage";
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

export const useChatPaneStore = create<PaneLayouts>()(
  persist((): PaneLayouts => ({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] }), {
    name: PANE_STORAGE_KEY,
    storage: createJSONStorage(paneStorage),
    // Extra fields of the v3 entry. Older versions read past those they do not know.
    partialize: (state) => savedPaneLayouts(state) as unknown as PaneLayouts,
    merge: (persisted) =>
      normalizePaneLayouts({
        ...(persisted && typeof persisted === "object" ? persisted : {}),
        layout: persistedLayout(persisted),
      }),
  }),
);

const retainPaneDrafts = () => {
  const layouts = useChatPaneStore.getState();
  setPaneDraftOwners([...allPaneTabs(layouts), ...closedWorkspaceTabs(layouts)]);
};
retainPaneDrafts();
useChatPaneStore.subscribe(retainPaneDrafts);

export function updatePaneLayouts(update: (layouts: PaneLayouts) => PaneLayouts) {
  const layouts = useChatPaneStore.getState();
  const next = keepPaneTabsUnique(update(layouts), layouts);
  if (next === layouts) return;
  useChatPaneStore.setState(
    rememberFocusedTools(
      paneWindowIds(next).reduce(
        (all, id) => setWindowPaneLayout(all, id, rememberFocusedChat(windowPaneLayout(all, id))),
        next,
      ),
    ),
  );
}

export function updateChatPaneLayout(
  update: (layout: ChatPaneLayout) => ChatPaneLayout,
  windowId = MAIN_PANE_WINDOW,
) {
  updatePaneLayouts((layouts) =>
    setWindowPaneLayout(layouts, windowId, update(windowPaneLayout(layouts, windowId))),
  );
}
