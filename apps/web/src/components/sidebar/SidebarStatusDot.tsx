import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export type SidebarStatusDot = "attention" | "failed" | "working" | "unread" | "waiting";

const DOT_CLASS_NAME = {
  attention: "bg-yellow-400",
  failed: "bg-error",
  working: "bg-info",
  unread: "bg-success",
  waiting: "bg-sidebar inset-ring-[1.5px] inset-ring-sidebar-foreground",
} satisfies Record<SidebarStatusDot, string>;

const MOST_URGENT_FIRST: readonly SidebarStatusDot[] = [
  "attention",
  "failed",
  "working",
  "unread",
  "waiting",
];

export function resolveSidebarStatusDot(
  status: ThreadListStatus,
  isUnread: boolean,
): SidebarStatusDot | null {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
    case "limited":
      return "attention";
    case "failed":
      return "failed";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
    case "connecting":
    case "reconnecting":
    case "offline":
      return "waiting";
    case "ready":
      return isUnread ? "unread" : null;
  }
}

export function mostUrgentSidebarDot(
  dots: ReadonlyArray<SidebarStatusDot | null>,
): SidebarStatusDot | null {
  return MOST_URGENT_FIRST.find((dot) => dots.includes(dot)) ?? null;
}

const DOT_SHAPE_CLASS_NAME = "absolute z-40 size-2.25 rounded-full border border-black/80";

/** The status dot in the margin of a row without an icon, level with the title's first line. */
export function SidebarRowDot(props: { dot: SidebarStatusDot | null; className: string }) {
  return props.dot ? (
    <span
      aria-hidden
      data-status-dot={props.dot}
      className={cn(
        DOT_SHAPE_CLASS_NAME,
        "pointer-events-none top-2.25",
        DOT_CLASS_NAME[props.dot],
        props.className,
      )}
    />
  ) : null;
}

/** An icon with a status dot on its corner. The dot is a picture only: the row says the status. */
export function SidebarDottedIcon(props: {
  dot: SidebarStatusDot | null;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center",
        props.className,
      )}
    >
      {props.children}
      {props.dot ? (
        <span
          aria-hidden
          data-status-dot={props.dot}
          className={cn(DOT_SHAPE_CLASS_NAME, "-end-1 -bottom-1", DOT_CLASS_NAME[props.dot])}
        />
      ) : null}
    </span>
  );
}
