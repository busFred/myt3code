/**
 * The start of a session's row: the dot stands between the line on its left and the title, clear of
 * both, and holds its place where there is no line. A thread group's rows stand on the group's line.
 */
export const SESSION_ROW_START = {
  list: { dot: "start-3.25", title: "ps-6.25", items: "ms-4.25" },
  group: { dot: "start-6", title: "ps-4", items: "ms-2" },
} as const;

export type SessionRowPlace = keyof typeof SESSION_ROW_START;
