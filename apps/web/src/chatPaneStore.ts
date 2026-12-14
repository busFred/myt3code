import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { EMPTY_CHAT_PANE_LAYOUT, type ChatPaneLayout } from "./chatPaneLayout.logic";
import { resolveStorage } from "./lib/storage";

export const useChatPaneStore = create<{ layout: ChatPaneLayout }>()(
  persist(() => ({ layout: EMPTY_CHAT_PANE_LAYOUT }), {
    name: "t3code:chat-panes:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
    ),
  }),
);

export function updateChatPaneLayout(update: (layout: ChatPaneLayout) => ChatPaneLayout) {
  const { layout } = useChatPaneStore.getState();
  const next = update(layout);
  if (next !== layout) useChatPaneStore.setState({ layout: next });
}
