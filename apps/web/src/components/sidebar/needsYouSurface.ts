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
// The same colors as they come out on the list, whatever is behind the tab.
const TAB: typeof ROW = {
  waits: {
    edge: "after:border-attention-edge",
    rest: "bg-[color-mix(in_srgb,var(--attention)_26%,var(--sidebar))] hover:bg-[color-mix(in_srgb,var(--attention)_36%,var(--sidebar))]",
    current:
      "bg-[color-mix(in_srgb,var(--attention)_50%,var(--sidebar))] ring-1 ring-inset ring-attention-edge",
  },
  beside: {
    edge: "after:border-info",
    rest: "bg-[color-mix(in_srgb,var(--info)_20%,var(--sidebar))] hover:bg-[color-mix(in_srgb,var(--info)_28%,var(--sidebar))]",
    current: "bg-[color-mix(in_srgb,var(--info)_40%,var(--sidebar))] ring-1 ring-inset ring-info",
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
