import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

/**
 * Calls `open` for each side chat the agent of `threadRef` opens (`open_side_chat`) while this chat
 * is on screen. Side chats that were already there, or that the user started, are left alone.
 */
export function useOpenAgentSideChats(
  threadRef: ScopedThreadRef | null,
  open: (sideChatRef: ScopedThreadRef) => void,
) {
  const openStable = useStableCallback(open);
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reacts to side chats the server reports, which no handler here starts
  useEffect(() => {
    const parentRef = threadKey === null ? null : parseScopedThreadKey(threadKey);
    if (parentRef === null) return;
    const { environmentId } = parentRef;
    const statusAtom = environmentShell.statusAtom(environmentId);
    const sideChatsAtom = environmentThreadShells.sideChatsAtom(parentRef);
    let known: Set<ThreadId> | null = null;
    const check = () => {
      // Before the first live snapshot an existing side chat would look like a new one.
      if (appAtomRegistry.get(statusAtom) !== "live") return;
      const sideChats = appAtomRegistry.get(sideChatsAtom);
      const seen = known;
      known = new Set(sideChats.map(({ id }) => id));
      if (seen === null) return;
      for (const { id, source } of sideChats) {
        if (!seen.has(id) && source.createdBy === "agent") {
          openStable(scopeThreadRef(environmentId, id));
        }
      }
    };
    const unsubscribeStatus = appAtomRegistry.subscribe(statusAtom, check);
    const unsubscribeSideChats = appAtomRegistry.subscribe(sideChatsAtom, check);
    check();
    return () => {
      unsubscribeStatus();
      unsubscribeSideChats();
    };
  }, [threadKey, openStable]);
}
