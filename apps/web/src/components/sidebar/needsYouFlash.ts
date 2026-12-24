import type { NeedsYouEntry } from "./needsYou.logic";

/**
 * Flashes a row once when its wait begins while the list is open. What waited before that, or
 * comes back through a filter, stays still.
 */
export function createNeedsYouFlash() {
  const openedAt = new Date().toISOString();
  let seen = new Map<string, string | null>();
  return (list: HTMLElement | null, entries: readonly NeedsYouEntry[]) => {
    const waiting = new Set(entries.map((entry) => entry.key));
    // A wait without a time cannot be told from the thread's next one, so it is forgotten when over.
    seen = new Map([...seen].filter(([key, since]) => since !== null || waiting.has(key)));
    const arrived = entries.filter(
      (entry) =>
        (!seen.has(entry.key) || seen.get(entry.key) !== entry.since) &&
        (entry.since ?? entry.thread.updatedAt) >= openedAt,
    );
    for (const entry of entries) seen.set(entry.key, entry.since);
    if (list === null || arrived.length === 0) return;
    const view = list.ownerDocument.defaultView;
    if (view?.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const { key, kind } of arrived) {
      const color = kind === "beside" ? "var(--info)" : "var(--attention)";
      list.querySelector(`[data-sidebar-row="${CSS.escape(key)}"]`)?.animate(
        [
          { backgroundColor: `color-mix(in srgb, ${color} 80%, transparent)`, offset: 0 },
          { backgroundColor: `color-mix(in srgb, ${color} 80%, transparent)`, offset: 0.3 },
        ],
        { duration: 1000, easing: "ease-out" },
      );
    }
  };
}
