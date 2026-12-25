import type { DesktopSaveWorkResult } from "@t3tools/contracts";

import { flushComposerDrafts, useComposerDraftStore } from "./composerDraftStore";
import { hostedServerMayWork } from "./hostedServers";
import { appDocuments } from "./lib/appWindows";
import { isOwnWindowPage } from "./ownWindowPage";
import { hasTypedQuestionAnswer } from "./questionAttachments";
import { hasUnsavedEdits } from "./settingsWindow/unsavedEdits";
import { hasActiveVoiceInputMatching } from "./speech/voiceInputSession";
import { hasTypedText, startTypedTextWatch } from "./typedText";

/** Writes one kind of text the user typed; false when it could not. */
type WorkSaver = () => boolean | Promise<boolean>;

const savers = new Set<WorkSaver>([flushComposerDrafts]);

export const addWorkSaver = (saver: WorkSaver) => void savers.add(saver);

// Longer than the app takes from here until it destroys the windows.
const KEEP_SAVING_MS = 60_000;
let stopKeepSaving = () => {};

/** Someone may type on until the window goes, so nothing waits for the usual moment any more. */
function keepSaving() {
  stopKeepSaving();
  const unsubscribe = useComposerDraftStore.subscribe(() =>
    // The store hands its new state to the storage right after it tells its listeners.
    queueMicrotask(flushComposerDrafts),
  );
  const timer = setTimeout(() => stopKeepSaving(), KEEP_SAVING_MS);
  stopKeepSaving = () => {
    clearTimeout(timer);
    unsubscribe();
    stopKeepSaving = () => {};
  };
}

/**
 * Saves what is typed in this page before the desktop app restarts on its own. The app destroys its
 * windows, so `beforeunload` never fires there; it is raised here, which runs every part of the page
 * that saves on leaving and hears from those that would ask the user first.
 */
export async function saveWork(): Promise<DesktopSaveWorkResult> {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  if (
    leaving.defaultPrevented ||
    hasUnsavedEdits() ||
    hasTypedQuestionAnswer() ||
    hasActiveVoiceInputMatching(() => true) ||
    hasTypedText(appDocuments())
  ) {
    return "unsaved";
  }
  const saved = await Promise.all(Array.from(savers, (save) => save()));
  if (!saved.every(Boolean)) return "failed";
  // Again, for what was typed while the slower ones were saving.
  if (!flushComposerDrafts()) return "failed";
  keepSaving();
  return !isOwnWindowPage() && hostedServerMayWork() ? "working" : "saved";
}

export function startSaveWork(): void {
  if (window.desktopBridge?.onSaveWork === undefined) return;
  startTypedTextWatch();
  window.desktopBridge.onSaveWork(saveWork);
}
