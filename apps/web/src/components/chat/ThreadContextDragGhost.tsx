import { T } from "gt-react";
import { AppWindowIcon, MessagesSquareIcon } from "lucide-react";
import { createPortal } from "react-dom";

import { textDirection } from "~/textDirection";

import { cn } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { usePortalContainer } from "../ui/portal-container";
import { NEW_WINDOW_SPOT_ATTRIBUTE, useThreadContextDragGhost } from "./threadContextDrag";

export function ThreadContextDragGhost() {
  const ghost = useThreadContextDragGhost();
  const view = useOwnerWindow();
  const container = usePortalContainer();
  if (ghost?.view !== view) return null;
  return createPortal(
    <>
      {ghost.newWindowSpot === null ? null : (
        <div
          {...{ [NEW_WINDOW_SPOT_ATTRIBUTE]: "" }}
          className={cn(
            "pointer-events-none fixed bottom-6 left-1/2 z-[99] flex -translate-x-1/2 items-center gap-2 rounded-lg border px-5 py-2.5 text-sm shadow-lg",
            ghost.newWindowSpot === "over"
              ? "border-primary bg-primary text-primary-foreground"
              : "bg-popover text-popover-foreground",
          )}
        >
          <AppWindowIcon className="size-4 shrink-0" />
          <T>New window</T>
        </div>
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-72 items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg"
        style={{ transform: `translate(${ghost.x + 12}px, ${ghost.y + 12}px)` }}
      >
        <MessagesSquareIcon className="size-4 shrink-0 text-secondary-label" />
        <span className="truncate" dir={textDirection(ghost.title)}>
          {ghost.title}
        </span>
        {ghost.count > 1 ? (
          <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-secondary-label">
            +{ghost.count - 1}
          </span>
        ) : null}
      </div>
    </>,
    container ?? document.body,
  );
}
