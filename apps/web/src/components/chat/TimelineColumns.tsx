import { useGT } from "gt-react";
import {
  createContext,
  memo,
  use,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { LIST_COLUMN, type TimelineColumnsController } from "./timelineColumnsController";

const TOP_FADE =
  "linear-gradient(to bottom, transparent, black var(--workspace-titlebar-scroll-fade-height))";

const TimelineColumnCtx = createContext(LIST_COLUMN);
const subscribeToNothing = () => () => {};

/** Whether this copy of a row is the one that runs its page; `controller` is null with one column. */
export function useRunsPage(controller: TimelineColumnsController | null, rowId: string): boolean {
  const column = use(TimelineColumnCtx);
  return useSyncExternalStore(
    controller?.subscribe ?? subscribeToNothing,
    () => controller?.runsPage(rowId, column) ?? true,
  );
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
  renderRow,
}: {
  readonly controller: TimelineColumnsController;
  readonly scrollNode: HTMLElement;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly columnCount: number;
  readonly columnWidth: number;
  readonly columnStride: number;
  readonly topFade: boolean;
  readonly renderRow: (row: MessagesTimelineRow) => ReactNode;
}) {
  const gt = useGT();
  const ranges = useSyncExternalStore(controller.subscribe, controller.ranges);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- places the columns against the list's laid-out rows before paint
  useLayoutEffect(() => {
    controller.committed({ rows, columnCount, columnWidth });
  });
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
          </div>
        );
      })}
    </div>,
    scrollNode,
  );
}
