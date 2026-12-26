import { cn } from "~/lib/utils";

import type { NeedsYouKind } from "./needsYou.logic";

// The edge is a border, the one part of these colors a contrast theme keeps.
const ROW_EDGE =
  "before:pointer-events-none before:absolute before:inset-y-0 before:start-0 before:border-s-3";
// `before` shows where a dragged tab goes.
const TAB_EDGE =
  "after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:border-t-3";

const ROW = {
  waits: {
    edge: "before:border-attention-edge",
    rest: "bg-attention/26 hover:bg-attention/36",
    current: "bg-attention/50 ring-1 ring-inset ring-attention-edge",
  },
  beside: {
    edge: "before:border-info",
    rest: "bg-info/20 hover:bg-info/28",
    current: "bg-info/40 ring-1 ring-inset ring-info",
  },
};
// The same tints on the list's surface, as the tab stands on another one.
const TAB: typeof ROW = {
  waits: {
    edge: "after:border-attention-edge",
    rest: "bg-sidebar hover:bg-sidebar bg-linear-to-b from-attention/26 to-attention/26 hover:from-attention/36 hover:to-attention/36",
    current:
      "bg-sidebar bg-linear-to-b from-attention/50 to-attention/50 ring-1 ring-inset ring-attention-edge",
  },
  beside: {
    edge: "after:border-info",
    rest: "bg-sidebar hover:bg-sidebar bg-linear-to-b from-info/20 to-info/20 hover:from-info/28 hover:to-info/28",
    current: "bg-sidebar bg-linear-to-b from-info/40 to-info/40 ring-1 ring-inset ring-info",
  },
};

/** How a session that waits for the user looks: its row in the list, and its tab. */
export function needsYouSurfaceClassName(
  kind: NeedsYouKind,
  current: boolean,
  place: "row" | "tab" = "row",
) {
  const {
    edge,
    rest,
    current: open,
  } = (place === "row" ? ROW : TAB)[kind === "beside" ? "beside" : "waits"];
  return cn(
    "text-sidebar-foreground",
    place === "row" ? ROW_EDGE : TAB_EDGE,
    edge,
    current ? open : rest,
  );
}
