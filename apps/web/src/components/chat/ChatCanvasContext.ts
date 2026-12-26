import { createContext, useContext } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { resolveChatCanvasLayout } from "./chatCanvasLayout";
import type { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";
import type { resolveChatCanvasModel } from "./canvasStore";

/** The inline details card's measured full-density height at a card width. */
export interface DetailsCardMeasurement {
  readonly threadRef: ScopedThreadRef;
  readonly width: number;
  readonly fullContentHeight: number;
}

export const ChatCanvasContext = createContext<{
  /** Absent where no chat can have columns of its own. */
  chatKey?: string;
  container: { width: number; height: number };
  lane: { padding: number; minChatWidth: number };
  layout: ReturnType<typeof resolveChatCanvasLayout>;
  previewKey: string | null;
  measureDetailsCard: (measurement: DetailsCardMeasurement) => void;
  detailsCardTopInset: number;
  /** Where an inline card sits when nothing overlaps it; null when the canvas is too narrow. */
  preferredDetailsCard: ReturnType<typeof resolveThreadDetailsCardLayout>;
  /** Where the inline card sits now; null when it shows as a popover. */
  detailsCardPlacement: ReturnType<typeof resolveThreadDetailsCardLayout>;
  /** Null before the canvas is measured and where the chat cannot split into columns. */
  columns?: ReturnType<typeof resolveChatCanvasModel>["columns"];
} | null>(null);

export const useChatCanvas = () => useContext(ChatCanvasContext);

export const ChatCanvasTimelineContext = createContext<{
  previewEndInset: number | null;
  registerTimeline: (element: HTMLElement | null) => void;
  /** Columns before the one the timeline's list sits in. */
  leadingColumns: number;
  columnWidth: number;
  /** From one column's start edge to the next one's. */
  columnStride: number;
} | null>(null);
