/**
 * The start of a session's row, by what it stands on: the list's own edge, the line of a project or
 * a section, or the line of a thread group. The dot, the arrow and the title have room of their own
 * there, so the title starts at the same place with and without the other two.
 */
export const SESSION_ROW_START = {
  edge: { dot: "start-0.5", arrow: "start-2.75", title: "ps-5.5", items: "ms-4" },
  line: { dot: "start-1.25", arrow: "start-3.5", title: "ps-6.5", items: "ms-4.75" },
  group: { dot: "start-4", arrow: "start-6.25", title: "ps-4.25", items: "ms-2.5" },
} as const;

export type SessionRowPlace = keyof typeof SESSION_ROW_START;
