import {
  insertInlineContextReference,
  leadingBoundary,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, use } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useComposerHandleContext } from "../../composerHandleContext";
import { terminalContextReference } from "../../lib/composerContextRecords";
import type { TerminalContextSelection } from "../../lib/terminalContext";
import { randomUUID } from "../../lib/utils";

/** The draft a tool tab writes to while its thread's chat is not mounted, or null. */
export const DetachedComposerDraftContext = createContext<ScopedThreadRef | DraftId | null>(null);

function appendToDraft(target: ScopedThreadRef | DraftId, text: string): void {
  const store = useComposerDraftStore.getState();
  const prompt = store.getComposerDraft(target)?.prompt ?? "";
  store.setPrompt(target, `${prompt}${leadingBoundary(prompt, prompt.length)}${text}`);
}

/**
 * Adds text at the end of the message: through the mounted composer, or to the thread's draft
 * when a tool tab's chat is not mounted. Null when neither exists.
 */
export function useAppendToComposer() {
  const composerRef = useComposerHandleContext();
  const detachedTarget = use(DetachedComposerDraftContext);
  return (text: string, options?: { readonly focus?: boolean }): boolean | null => {
    if (detachedTarget !== null) {
      appendToDraft(detachedTarget, text);
      return true;
    }
    return (
      composerRef?.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true, ...options }) ??
      null
    );
  };
}

export function addTerminalContextToDraft(
  threadRef: ScopedThreadRef,
  target: ScopedThreadRef | DraftId,
  selection: TerminalContextSelection,
): boolean {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  const prompt = draft?.prompt ?? "";
  const context = {
    id: randomUUID(),
    threadId: threadRef.threadId,
    createdAt: new Date().toISOString(),
    ...selection,
  };
  return store.insertTerminalContext(
    target,
    insertInlineContextReference(prompt, prompt.length, terminalContextReference(context)).prompt,
    context,
    draft?.terminalContexts.length ?? 0,
  );
}
