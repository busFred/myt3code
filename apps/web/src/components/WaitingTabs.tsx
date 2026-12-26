import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { deadlineStore } from "@t3tools/client-runtime/clock";
import { type ChatPane, chatTabKey, type PaneTab } from "../chatPaneLayout.logic";
import { cn } from "../lib/utils";
import { environmentThreadShells } from "../state/threads";
import { chatsNeedingYou, type NeedsYouKind } from "./sidebar/needsYou.logic";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const chatsNeedingYouAtom = Atom.make((get) => {
  const threads = get(environmentThreadShells.threadShellsAtom);
  const now = Date.now();
  // The end of a snooze changes no thread, so it has to be waited for.
  let nextWake: number | null = null;
  for (const { snoozedUntil } of threads) {
    const wake = snoozedUntil == null ? Number.NaN : Date.parse(snoozedUntil);
    if (wake > now && (nextWake === null || wake < nextWake)) nextWake = wake;
  }
  get.addFinalizer(deadlineStore(nextWake).subscribe(() => get.refreshSelf()));
  return chatsNeedingYou(threads, new Date(now).toISOString());
}).pipe(Atom.withLabel("web-chats-needing-you"));

const kindOf = (tab: PaneTab, chats: ReadonlyMap<string, NeedsYouKind>) =>
  tab.kind === "server" ? chats.get(scopedThreadKey(tab.threadRef)) : undefined;

/** What the chat in this tab waits for, as its session's row in the list shows it. */
export const useTabNeedsYou = (tab: PaneTab): NeedsYouKind | undefined =>
  useAtomValue(chatsNeedingYouAtom, (chats) => kindOf(tab, chats));

/**
 * At one end of the strip: a mark for a waiting tab that is scrolled out of sight there. It stands
 * in the strip itself and sticks to its end, so nothing has to follow the scrolling.
 */
export function WaitingTabMark({ pane, end }: { readonly pane: ChatPane; readonly end: boolean }) {
  const waiting = useAtomValue(chatsNeedingYouAtom, (chats) =>
    pane.tabs
      .filter((tab) => kindOf(tab, chats) !== undefined)
      .map(chatTabKey)
      .join(" "),
  );
  return waiting === "" ? null : <Mark key={`${waiting}:${pane.tabs.length}`} end={end} />;
}

function Mark({ end }: { readonly end: boolean }) {
  const gt = useGT();
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const [hidden, setHidden] = useState<Element | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser tells which waiting tabs are scrolled out of the strip
  useEffect(() => {
    const strip = place?.closest<HTMLElement>("[data-chat-pane-tabs]");
    const view = strip?.ownerDocument.defaultView;
    if (!strip || !view) return;
    const out = new Set<Element>();
    const observer = new view.IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting, boundingClientRect: tab, rootBounds } of entries) {
          const middle = rootBounds === null ? 0 : (rootBounds.left + rootBounds.right) / 2;
          const isRight = tab.left > middle;
          const atEnd = isRight === (view.getComputedStyle(strip).direction !== "rtl");
          if (!isIntersecting && atEnd === end) out.add(target);
          else out.delete(target);
        }
        // The nearest one: the last before the strip, the first after it.
        const inOrder = [...strip.querySelectorAll("[data-needs-you]")].filter((tab) =>
          out.has(tab),
        );
        setHidden((end ? inOrder[0] : inOrder.at(-1)) ?? null);
      },
      { root: strip, threshold: 0.25 },
    );
    for (const tab of strip.querySelectorAll("[data-needs-you]")) observer.observe(tab);
    return () => observer.disconnect();
  }, [place, end]);
  return (
    <span ref={setPlace} className={cn("sticky z-20 w-0 self-stretch", end ? "end-0" : "start-0")}>
      {hidden === null ? null : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt`Show the tab that waits for you`}
              className={cn(
                "absolute inset-y-0 w-2.5 cursor-pointer border-y-0 border-attention-edge bg-attention outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                end ? "end-0" : "start-0",
              )}
              onClick={() => hidden.scrollIntoView({ block: "nearest", inline: "center" })}
            />
          }
          label={gt`Show the tab that waits for you`}
          side="bottom"
        />
      )}
    </span>
  );
}
