import { ChatColumns, ChatLineWidth } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import type { ChatColumnsRequest } from "./chatColumns";

const STORAGE_KEY = "t3code:chat-columns:v1";
const MAX_SAVED_CHATS = 200;

const ChatColumnsChoice = Schema.Struct({
  columns: ChatColumns,
  fit: Schema.Boolean,
  /** Null follows the chat width setting. */
  lineWidth: Schema.NullOr(ChatLineWidth),
});
type ChatColumnsChoice = typeof ChatColumnsChoice.Type;

const SavedChoices = Schema.Record(Schema.String, ChatColumnsChoice);

/** Chats whose columns differ from the settings, by thread key, the last changed one last. */
const useChatColumnsStore = create<{
  readonly choices: Readonly<Record<string, ChatColumnsChoice>>;
}>(() => ({ choices: readLocalStorageValue(STORAGE_KEY, {}, SavedChoices) }));

function saveChoices(choices: Readonly<Record<string, ChatColumnsChoice>>) {
  useChatColumnsStore.setState({ choices });
  writeLocalStorageValue(STORAGE_KEY, choices, {}, SavedChoices);
}

/** What the chat asks for: its own columns, else the settings. */
export function useChatColumnsRequest(chatKey: string): ChatColumnsRequest {
  const own = useChatColumnsStore((state) => state.choices[chatKey]);
  const columns = useClientSettings((settings) => settings.chatColumns);
  const fit = useClientSettings((settings) => settings.chatColumnsFit);
  const lineWidth = useClientSettings((settings) => settings.chatLineWidth);
  const minLineWidth = useClientSettings((settings) => settings.chatMinLineWidth);
  const whenNarrow = useClientSettings((settings) => settings.chatColumnsWhenNarrow);
  return { ...(own ?? { columns, fit, lineWidth }), minLineWidth, whenNarrow };
}

export const useHasOwnChatColumns = (chatKey: string) =>
  useChatColumnsStore((state) => state.choices[chatKey] !== undefined);

/** Gives one chat its own columns. */
export function setOwnChatColumns(chatKey: string, choice: ChatColumnsChoice) {
  const { [chatKey]: _, ...others } = useChatColumnsStore.getState().choices;
  const settings = getClientSettings();
  const same =
    choice.columns === settings.chatColumns &&
    choice.fit === settings.chatColumnsFit &&
    choice.lineWidth === settings.chatLineWidth;
  saveChoices(
    same
      ? others
      : Object.fromEntries([
          ...Object.entries(others).slice(1 - MAX_SAVED_CHATS),
          [chatKey, choice] as const,
        ]),
  );
}

export function resetOwnChatColumns(chatKey: string) {
  const { [chatKey]: _, ...others } = useChatColumnsStore.getState().choices;
  saveChoices(others);
}

/** Changes the settings, and with them every chat, also those with columns of their own. */
export function setEveryChatColumns({ columns, fit, lineWidth }: ChatColumnsChoice) {
  saveChoices({});
  void updateClientSettings({
    chatColumns: columns,
    chatColumnsFit: fit,
    chatLineWidth: lineWidth,
  });
}
