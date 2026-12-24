import {
  CHAT_LINE_WIDTH_STEP,
  MAX_CHAT_COLUMNS,
  MAX_CHAT_LINE_WIDTH,
  MIN_CHAT_LINE_WIDTH,
  type ChatColumnsWhenNarrow,
} from "@t3tools/contracts/settings";

export const CHAT_COLUMN_GAP = 24;
/** Shorter lines hold two or three words, so even a chat that keeps its columns drops one here. */
const SHORTEST_KEPT_LINE_WIDTH = 20;

export interface ChatColumnsRequest {
  readonly columns: number;
  readonly fit: boolean;
  /** Null follows the chat width setting. */
  readonly lineWidth: number | null;
  /**
   * Characters per line below which columns do not fit, unless the chat keeps them. A narrower line
   * width asked for wins.
   */
  readonly minLineWidth: number;
  readonly whenNarrow: ChatColumnsWhenNarrow;
}

export interface ChatColumns {
  readonly count: number;
  /** Columns the pane fits at the shortest lines allowed. */
  readonly maxCount: number;
  /** Characters per line. */
  readonly chars: number;
  /** The widest line on offer: one that keeps a fixed count, or any that fits one column. */
  readonly maxChars: number;
  /** One column's width in pixels. */
  readonly width: number;
}

const columnWidth = (chars: number, charWidth: number) => Math.ceil(chars * charWidth);

/** The room `count` columns take, gaps included. */
export const spanWidth = (count: number, width: number) =>
  count * width + (count - 1) * CHAT_COLUMN_GAP;

const clampLineWidth = (chars: number) =>
  Math.max(
    MIN_CHAT_LINE_WIDTH,
    Math.min(MAX_CHAT_LINE_WIDTH, Math.round(chars / CHAT_LINE_WIDTH_STEP) * CHAT_LINE_WIDTH_STEP),
  );

/** The line width asked for, in characters; a chat width preset counts as the width it draws. */
const requestedLineWidth = (request: ChatColumnsRequest, charWidth: number, presetWidth: number) =>
  request.lineWidth ?? clampLineWidth(presetWidth / charWidth);

/** Shortens the lines step by step, down to the shortest allowed, before it drops columns. */
export function resolveChatColumns({
  request,
  available,
  charWidth,
  presetWidth,
}: {
  readonly request: ChatColumnsRequest;
  readonly available: number;
  readonly charWidth: number;
  readonly presetWidth: number;
}): ChatColumns {
  const fitting = (chars: number) =>
    Math.max(
      1,
      Math.min(
        MAX_CHAT_COLUMNS,
        Math.floor(
          (available + CHAT_COLUMN_GAP) / (columnWidth(chars, charWidth) + CHAT_COLUMN_GAP),
        ),
      ),
    );
  const lineWidth = requestedLineWidth(request, charWidth, presetWidth);
  const shortest = Math.min(
    request.whenNarrow === "keep" ? SHORTEST_KEPT_LINE_WIDTH : request.minLineWidth,
    lineWidth,
  );
  const maxCount = fitting(shortest);
  const count = request.fit
    ? fitting(lineWidth)
    : request.whenNarrow === "one" && request.columns > maxCount
      ? 1
      : Math.min(request.columns, maxCount);
  const widestLine = (columns: number) => {
    let chars = MAX_CHAT_LINE_WIDTH;
    while (chars > shortest && spanWidth(columns, columnWidth(chars, charWidth)) > available)
      chars -= CHAT_LINE_WIDTH_STEP;
    return chars;
  };
  const maxChars = widestLine(request.fit ? 1 : count);
  // One column on a chat width preset keeps the preset's own width.
  if (count === 1 && request.lineWidth === null) {
    const width = Math.min(presetWidth, available);
    return { count, maxCount, maxChars, width, chars: Math.round(width / charWidth) };
  }
  const chars = Math.min(lineWidth, widestLine(count));
  return {
    count,
    maxCount,
    maxChars,
    chars,
    width: Math.min(columnWidth(chars, charWidth), available),
  };
}
