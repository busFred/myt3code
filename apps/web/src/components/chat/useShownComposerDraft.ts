import { useSyncExternalStore } from "react";

import {
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  readComposerThreadDraft,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useThreadPopoutStore, workingWindow } from "../../threadPopoutStore";

const ELSEWHERE_DELAY_MS = 150;

/**
 * The draft a composer shows. While the user types it in another window with the same chat, this
 * one follows a moment later, so a second composer does not slow each key down. It catches up the
 * moment its own window is used, before a key can reach it with older text.
 */
export function useShownComposerDraft(target: ComposerThreadTarget): ComposerThreadDraftState {
  const view = useOwnerWindow();
  const subscribe = (onChange: () => void) => {
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      timer = undefined;
      onChange();
    };
    const stops = [
      useComposerDraftStore.subscribe(() => {
        if (workingWindow() === view) update();
        else if (timer === undefined) timer = window.setTimeout(update, ELSEWHERE_DELAY_MS);
      }),
      useThreadPopoutStore.subscribe(() => {
        if (timer !== undefined && workingWindow() === view) update();
      }),
    ];
    return () => {
      window.clearTimeout(timer);
      for (const stop of stops) stop();
    };
  };
  return useSyncExternalStore(subscribe, () => readComposerThreadDraft(target));
}
