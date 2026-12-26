import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import {
  createContext,
  memo,
  use,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  LIST_COLUMN,
  type MovedBlock,
  type TimelineColumnsController,
} from "./timelineColumnsController";

const TOP_FADE =
  "linear-gradient(to bottom, transparent, black var(--workspace-titlebar-scroll-fade-height))";

const TimelineColumnCtx = createContext(LIST_COLUMN);

/** The column of this copy of a row, and whether its page or app is shown there. */
export function useTimelinePagePlace(controller: TimelineColumnsController, rowId: string) {
  const column = use(TimelineColumnCtx);
  const shows = useSyncExternalStore(controller.subscribe, () =>
    controller.runsPage(rowId, column),
  );
  return { column, shows };
}

const TimelineColumnRow = memo(function TimelineColumnRow({
  controller,
  row,
  renderRow,
}: {
  readonly controller: TimelineColumnsController;
  readonly row: MessagesTimelineRow;
  readonly renderRow: (row: MessagesTimelineRow) => ReactNode;
}) {
  return (
    <div ref={controller.attachRow(row.id)} data-timeline-column-row className="flow-root">
      {renderRow(row)}
    </div>
  );
});

/** At the edge of the gap a block left: what stood there, and a way to bring it back. */
function MovedBlockNote({
  controller,
  block,
}: {
  readonly controller: TimelineColumnsController;
  readonly block: MovedBlock;
}) {
  const gt = useGT();
  const { name, kind, edge } = block;
  const what = {
    page: name ? gt`Page: ${{ name }}` : gt`The page`,
    app: name ? gt`App: ${{ name }}` : gt`The app`,
    picture: name ? gt`Picture: ${{ name }}` : gt`The picture`,
    diagram: gt`The diagram`,
    video: name ? gt`Video: ${{ name }}` : gt`The video`,
    other: gt`This part`,
  }[kind];
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 flex h-7 items-center overflow-hidden px-1",
        edge === "top"
          ? "top-[calc(var(--timeline-gap-top)-1.75rem)] [clip-path:inset(max(0px,calc(1.75rem-var(--timeline-gap-top)))_0_0_0)]"
          : "bottom-[calc(var(--timeline-gap-foot)+1.25rem)]",
      )}
    >
      <Button
        size="xs"
        variant="ghost-muted"
        className="pointer-events-auto max-w-full"
        onClick={() => controller.bringBack(block)}
      >
        {edge === "top" ? <ArrowLeftIcon /> : <ArrowRightIcon />}
        <span className="truncate">
          {edge === "top"
            ? gt`${{ what }} is in the previous column`
            : gt`${{ what }} is in the next column`}
        </span>
      </Button>
    </div>
  );
}

/**
 * Lives inside the list's scroll node, stuck to its viewport, so the wheel, touch and scroll keys
 * over any column move the one scroll position.
 */
export function TimelineColumns({
  controller,
  scrollNode,
  rows,
  columnCount,
  columnWidth,
  columnStride,
  topFade,
  composerInset,
  header,
  renderRow,
}: {
  readonly controller: TimelineColumnsController;
  readonly scrollNode: HTMLElement;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly columnCount: number;
  readonly columnWidth: number;
  readonly columnStride: number;
  readonly topFade: boolean;
  readonly composerInset: number;
  /** What the list has above its first row, which here stands above it in a column. */
  readonly header: ReactNode;
  readonly renderRow: (row: MessagesTimelineRow) => ReactNode;
}) {
  const gt = useGT();
  const ranges = useSyncExternalStore(controller.subscribe, controller.ranges);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- places the columns against the list's laid-out rows before paint
  useLayoutEffect(() => {
    controller.committed({ rows, columnCount, columnWidth, composerInset });
  });
  const moved = useSyncExternalStore(controller.subscribe, controller.moved);
  const noteAt = (column: number, edge: MovedBlock["edge"]) => {
    const block = moved.find((entry) => entry.column === column && entry.edge === edge);
    return block ? <MovedBlockNote key={edge} controller={controller} block={block} /> : null;
  };
  return createPortal(
    <div
      ref={(element) => controller.attachRoot(element)}
      role="group"
      aria-label={gt`Earlier messages`}
      data-timeline-columns
      className="sticky bottom-0 h-0"
      onClickCapture={(event) => controller.holdDisclosure(event.target)}
    >
      {Array.from({ length: columnCount }, (_, index) => columnCount - 1 - index).map((column) => {
        const range = ranges[column];
        return (
          <div
            key={column}
            className="absolute bottom-0 h-(--timeline-column-height) pb-2 after:absolute after:inset-y-0 after:-end-3 after:border-e after:border-border/60"
            style={{ insetInlineStart: -(column + 1) * columnStride, width: columnWidth }}
          >
            <div
              data-timeline-column={column}
              className="relative h-full overflow-clip"
              // Only the first column has more above its top edge.
              style={{ maskImage: topFade && column === columnCount - 1 ? TOP_FADE : undefined }}
            >
              <div className="absolute inset-x-0 bottom-0">
                <TimelineColumnCtx value={column}>
                  {range && range.first === 0 && range.last >= 0 ? header : null}
                  {range
                    ? rows
                        .slice(range.first, range.last + 1)
                        .map((row) => (
                          <TimelineColumnRow
                            key={row.id}
                            controller={controller}
                            row={row}
                            renderRow={renderRow}
                          />
                        ))
                    : null}
                </TimelineColumnCtx>
              </div>
            </div>
            <div data-timeline-notes={column} className="pointer-events-none absolute inset-0">
              {noteAt(column, "top")}
              {noteAt(column, "foot")}
            </div>
          </div>
        );
      })}
      <div
        data-timeline-notes={LIST_COLUMN}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-(--timeline-column-height)"
      >
        <div className="messages-timeline-row-frame h-full">
          <div className="chat-content-lane relative h-full">{noteAt(LIST_COLUMN, "top")}</div>
        </div>
      </div>
    </div>,
    scrollNode,
  );
}
