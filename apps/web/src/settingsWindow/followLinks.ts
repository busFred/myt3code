import type { RouterHistory } from "@tanstack/react-router";

/**
 * Goes to the place another window asks for once `load` has its page. Whatever is opened while
 * that loads is the newer choice, be it another link, a click in this window, or back and forward.
 */
export function followLinks(input: {
  readonly history: Pick<RouterHistory, "subscribe">;
  readonly onLink: (go: (href: string) => void) => () => void;
  readonly load: (href: string) => Promise<unknown>;
  readonly open: (href: string) => void;
}): () => void {
  let latest = 0;
  const stopHistory = input.history.subscribe(({ action }) => {
    // An old link's address is replaced by the new one, which nobody asked for.
    if (action.type !== "REPLACE") latest += 1;
  });
  const stopLinks = input.onLink(async (href) => {
    const request = ++latest;
    await input.load(href);
    if (request === latest) input.open(href);
  });
  return () => {
    stopHistory();
    stopLinks();
  };
}
