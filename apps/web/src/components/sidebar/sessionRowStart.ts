/**
 * One step for every level: the middle of an arrow stands 11 px right of its parent's, a project's
 * 12 px from the edge, and a line runs under the arrow whose rows it holds. `arrow` is a 24 px click
 * area that ends at the title; `items` puts their line under it. A thread group counts as a level.
 */
export const SESSION_ROW_START = {
  list: { arrow: "start-1.5 justify-end", title: "ps-7.5", items: "ms-5.5" },
  group: { arrow: "start-4.25 justify-end", title: "ps-4.75", items: "ms-2.75" },
  needsYou: { arrow: "start-0 justify-start ps-0.5", title: "ps-3.75", items: "ms-2" },
} as const;

export type SessionRowPlace = keyof typeof SESSION_ROW_START;
