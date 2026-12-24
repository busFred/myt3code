import {
  HIGHEST_CHAT_MIN_LINE_WIDTH,
  LOWEST_CHAT_MIN_LINE_WIDTH,
  MAX_CHAT_LINE_WIDTH,
  MIN_CHAT_LINE_WIDTH,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { NumberControl, SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import type { RowExtras } from "./rowExtras";

export function ChatColumnsRow(extras: RowExtras) {
  const gt = useGT();
  const columns = useClientSettings((settings) => settings.chatColumns);
  const fit = useClientSettings((settings) => settings.chatColumnsFit);
  // The columns button can ask for more than the four on offer here.
  const counts = [1, 2, 3, 4, ...(columns > 4 ? [columns] : [])];
  return (
    <Row
      id="chat-columns"
      {...extras}
      control={
        <SelectControl
          value={fit ? "fit" : String(columns)}
          options={[
            ...counts.map((count) => ({ value: String(count), label: String(count) })),
            { value: "fit", label: gt`As many as fit` },
          ]}
          onChange={(value) =>
            void updateClientSettings(
              value === "fit"
                ? { chatColumnsFit: true }
                : { chatColumns: Number(value), chatColumnsFit: false },
            )
          }
        />
      }
    />
  );
}

export function LineWidthRow(extras: RowExtras) {
  const gt = useGT();
  const lineWidth = useClientSettings((settings) => settings.chatLineWidth);
  return (
    <Row
      id="chat-width"
      {...extras}
      control={
        <NumberControl
          value={lineWidth}
          placeholder={gt`Auto`}
          unit={gt`characters`}
          min={MIN_CHAT_LINE_WIDTH}
          max={MAX_CHAT_LINE_WIDTH}
          onCommit={(value) => void updateClientSettings({ chatLineWidth: Math.round(value) })}
        />
      }
    />
  );
}

export function ColumnsWhenNarrowRow(extras: RowExtras) {
  const gt = useGT();
  const value = useClientSettings((settings) => settings.chatColumnsWhenNarrow);
  return (
    <Row
      id="chat-columns-narrow"
      {...extras}
      control={
        <SelectControl
          value={value}
          options={[
            { value: "keep", label: gt`Keep my columns` },
            { value: "one", label: gt`Go straight to one column` },
            { value: "fewer", label: gt`Take away one column at a time` },
          ]}
          onChange={(next) => void updateClientSettings({ chatColumnsWhenNarrow: next })}
        />
      }
    />
  );
}

/** Only for a chat that gives up columns, so it is not there while the chat keeps them. */
export function ShortestLineRow(extras: RowExtras) {
  const gt = useGT();
  const whenNarrow = useClientSettings((settings) => settings.chatColumnsWhenNarrow);
  const shortest = useClientSettings((settings) => settings.chatMinLineWidth);
  if (whenNarrow === "keep") return null;
  return (
    <Row
      id="chat-columns-min-width"
      {...extras}
      control={
        <NumberControl
          value={shortest}
          unit={gt`characters`}
          min={LOWEST_CHAT_MIN_LINE_WIDTH}
          max={HIGHEST_CHAT_MIN_LINE_WIDTH}
          onCommit={(value) => void updateClientSettings({ chatMinLineWidth: Math.round(value) })}
        />
      }
    />
  );
}

export function ColumnsButtonRow(extras: RowExtras) {
  const gt = useGT();
  const scope = useClientSettings((settings) => settings.chatColumnsButtonScope);
  return (
    <Row
      id="chat-columns-button"
      {...extras}
      control={
        <SelectControl
          value={scope}
          options={[
            { value: "tab", label: gt`Only that tab` },
            { value: "every", label: gt`Every chat` },
          ]}
          onChange={(next) => void updateClientSettings({ chatColumnsButtonScope: next })}
        />
      }
    />
  );
}
