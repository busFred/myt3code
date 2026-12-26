/**
 * One step for every level: an arrow's middle stands 11 px right of its parent's, a project's 12 px
 * from the edge, over the line of the rows it holds. The arrow is a strip that ends before the title.
 * A thread group counts as a level. "root" is a session beside the projects, in a project's columns.
 */
export const SESSION_ROW_START = {
  root: { arrow: "w-5 pe-px", title: "ps-6", items: "ms-2.75" },
  list: { arrow: "ms-3.5 w-4", title: "ps-7.5", items: "ms-5.5" },
  group: { arrow: "ms-0.75 w-4", title: "ps-4.75", items: "ms-2.75" },
} as const;

export type SessionRowPlace = keyof typeof SESSION_ROW_START;
