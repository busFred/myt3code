import { isSettingsWindowPage } from "./openSettings";

/** Saves everything one part of the window has unsaved. False when something could not be saved. */
type SaveAll = () => Promise<boolean>;

const unsaved = new Map<string, SaveAll>();
const holdUnload = (event: BeforeUnloadEvent) => event.preventDefault();

/** Says that `key` has edits closing would lose, or with null that it has none. */
export function setUnsavedEdits(key: string, saveAll: SaveAll | null): void {
  const had = unsaved.size > 0;
  if (saveAll === null) unsaved.delete(key);
  else unsaved.set(key, saveAll);
  const has = unsaved.size > 0;
  if (had === has) return;
  const bridge = window.desktopBridge;
  if (bridge?.setSettingsWindowUnsaved && isSettingsWindowPage()) {
    // The desktop app asks this page before it closes the window or quits.
    void bridge.setSettingsWindowUnsaved(has);
  } else if (has) window.addEventListener("beforeunload", holdUnload);
  else window.removeEventListener("beforeunload", holdUnload);
}

/** In the desktop settings window no `beforeunload` listener says so; the app hears it instead. */
export const hasUnsavedEdits = (): boolean => unsaved.size > 0;

export async function saveUnsavedEdits(): Promise<boolean> {
  const results = await Promise.all([...unsaved.values()].map((saveAll) => saveAll()));
  return results.every(Boolean);
}
