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

const DOT_SHAPE_CLASS_NAME = "size-2.25 rounded-full border border-black/80";

/** A status dot on its own. It is a picture only: what stands beside it says the status. */
export function SidebarDot(props: { dot: SidebarStatusDot }) {
  return (
    <span
      aria-hidden
      data-status-dot={props.dot}
      className={cn("shrink-0", DOT_SHAPE_CLASS_NAME, DOT_CLASS_NAME[props.dot])}
    />
  );
}

/**
 * The end of a row without an icon: its status dot, level with the title's first line, then its
 * time. The dot's place stays while there is no dot, or the title would wrap anew as one comes.
 */
export function SidebarRowEnd(props: { dot: SidebarStatusDot | null; children?: ReactNode }) {
  return (
    <span className="ms-auto flex shrink-0 items-start gap-1.25">
      <span
        aria-hidden
        data-status-dot={props.dot ?? undefined}
        className={cn(
          "mt-1 size-2.25 shrink-0",
          props.dot && cn(DOT_SHAPE_CLASS_NAME, DOT_CLASS_NAME[props.dot]),
        )}
      />
      {props.children}
    </span>
  );
}

/**
 * A row's title on up to two lines. Its end takes room from the first line only, so it floats, in a
 * block of its own that keeps its side when the title runs the other way.
 */
export function SidebarRowTitle(props: { end: ReactNode; children: ReactNode }) {
  return (
    <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
      <span className="block">
        {props.end ? (
          <span className="float-end flex h-4.5 max-w-1/2 ps-2">{props.end}</span>
        ) : null}
        {props.children}
      </span>
    </span>
  );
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
          className={cn(
            DOT_SHAPE_CLASS_NAME,
            "absolute -end-1 -bottom-1 z-40",
            DOT_CLASS_NAME[props.dot],
          )}
        />
      ) : null}
    </span>
  );
}
