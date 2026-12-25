/**
 * The start of a session's row: the arrow of its items stands between the line on its left and the
 * title, and its place stays empty without items. Each `arrow` is the start of a 24 px click area
 * that ends at the title, or in Needs you above the state icon, and `items` puts the line of the
 * items under the middle of the arrow. A thread group's rows stand on the group's line.
 */
export const SESSION_ROW_START = {
  list: { arrow: "start-px justify-end", title: "ps-6.25", items: "ms-4.25" },
  group: { arrow: "start-3 justify-end", title: "ps-4", items: "ms-2" },
  needsYou: { arrow: "start-0 justify-start ps-0.5", title: "ps-3.75", items: "ms-2" },
} as const;

export type SessionRowPlace = keyof typeof SESSION_ROW_START;
