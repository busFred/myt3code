import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { observeResize } from "~/lib/observeResize";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TimelineRowIdCtx } from "./timelineRowState";

type MovableRow = Extract<MessagesTimelineRow, { kind: "html-render" | "mcp-app" }>;

interface Movable {
  readonly element: HTMLElement;
  /** Where its row is mounted, by column. */
  readonly slots: Map<number, HTMLElement>;
  height: number;
  readonly stop: () => void;
}

const NO_ROWS: readonly string[] = [];

/** `moveBefore` keeps a page running. Where a browser lacks it, the page starts again. */
function moveInto(slot: HTMLElement, element: HTMLElement) {
  if (element.parentElement === slot) return;
  if ("moveBefore" in slot && element.isConnected && slot.isConnected) {
    (slot as HTMLElement & { moveBefore: (node: Node, child: Node | null) => void }).moveBefore(
      element,
      null,
    );
  } else slot.append(element);
}

/**
 * Pages and apps while the timeline has several columns. Each runs once, in an element of its own
 * that moves to the column showing it; a row that is mounted without it keeps its height.
 */
export function createTimelineMovables() {
  const movables = new Map<string, Movable>();
  const listeners = new Set<() => void>();
  let shown = NO_ROWS;
  const notify = () => {
    shown = [...movables.keys()];
    for (const listener of listeners) listener();
  };
  const place = (movable: Movable, slot: HTMLElement) => {
    // An app in full screen is drawn over everything, wherever it stands.
    if (movable.element.querySelector(":popover-open")) return;
    moveInto(slot, movable.element);
    for (const other of movable.slots.values())
      other.style.height = other === slot ? "" : `${movable.height}px`;
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    rowIds: () => shown,
    elementOf: (rowId: string) => movables.get(rowId)?.element,
    /** The row is mounted in `column`; the cleanup runs as it goes. */
    attach: (rowId: string, column: number, slot: HTMLElement) => {
      let movable = movables.get(rowId);
      if (!movable) {
        const element = slot.ownerDocument.createElement("div");
        const created: Movable = {
          element,
          slots: new Map(),
          height: 0,
          stop: observeResize(element, () => {
            if (!element.isConnected || element.offsetHeight === 0) return;
            created.height = element.offsetHeight;
            for (const other of created.slots.values())
              if (!other.contains(element)) other.style.height = `${created.height}px`;
          }),
        };
        movable = created;
        movables.set(rowId, created);
        notify();
      }
      const own = movable;
      own.slots.set(column, slot);
      if (own.element.parentElement === null) place(own, slot);
      else if (!slot.contains(own.element)) slot.style.height = `${own.height}px`;
      return () => {
        if (own.slots.get(column) === slot) own.slots.delete(column);
        const next = own.slots.values().next().value;
        if (next && slot.contains(own.element)) place(own, next);
        // The list can mount the row again in the same commit.
        queueMicrotask(() => {
          if (own.slots.size > 0 || movables.get(rowId) !== own) return;
          own.stop();
          movables.delete(rowId);
          notify();
        });
      };
    },
    show: (rowId: string, column: number) => {
      const movable = movables.get(rowId);
      const slot = movable?.slots.get(column);
      if (movable && slot) place(movable, slot);
    },
  };
}
export type TimelineMovables = ReturnType<typeof createTimelineMovables>;

/** The place of a page or app in one copy of its row. */
export function TimelineMovableSlot({
  movables,
  rowId,
  column,
  shows,
}: {
  readonly movables: TimelineMovables;
  readonly rowId: string;
  readonly column: number;
  /** Whether this copy is the one that shows it. */
  readonly shows: boolean;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lends this row's element to the page, which outlives it
  useLayoutEffect(
    () => (slot ? movables.attach(rowId, column, slot) : undefined),
    [column, movables, rowId, slot],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the page here before paint, once this column shows it
  useLayoutEffect(() => {
    if (slot && shows) movables.show(rowId, column);
  }, [column, movables, rowId, shows, slot]);
  return <div ref={setSlot} data-timeline-whole />;
}

export function TimelineMovableRows({
  movables,
  rows,
  renderRow,
}: {
  readonly movables: TimelineMovables;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly renderRow: (row: MovableRow) => ReactNode;
}) {
  const rowIds = useSyncExternalStore(movables.subscribe, movables.rowIds);
  return rowIds.map((rowId) => {
    const row = rows.find((candidate) => candidate.id === rowId);
    const element = movables.elementOf(rowId);
    return element && (row?.kind === "html-render" || row?.kind === "mcp-app")
      ? createPortal(
          <TimelineRowIdCtx value={rowId}>{renderRow(row)}</TimelineRowIdCtx>,
          element,
          rowId,
        )
      : null;
  });
}
