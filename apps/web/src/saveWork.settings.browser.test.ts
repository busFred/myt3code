import type { DesktopBridge, DesktopSaveWorkResult } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../test/render";

// A page is the settings window from its first module on, so this file loads the app's own late.
it("the desktop settings window says that it has unsaved edits", async () => {
  const before = location.href;
  history.replaceState(null, "", "/settings-window");
  const { setUnsavedEdits } = await import("./settingsWindow/unsavedEdits");
  const { startSaveWork } = await import("./saveWork");
  history.replaceState(null, "", before);
  const told = vi.fn(async (_unsaved: boolean) => {});
  let ask: (() => Promise<DesktopSaveWorkResult>) | undefined;
  using _bridge = stubGlobal("desktopBridge", {
    setSettingsWindowUnsaved: told,
    getClientSettings: async () => null,
    getLocalEnvironmentBootstraps: () => [],
    onSaveWork: (listener) => {
      ask = listener;
      return () => {};
    },
  } as Partial<DesktopBridge> as DesktopBridge);
  startSaveWork();
  expect(await ask!()).toBe("saved");
  const save = vi.fn(async () => true);
  setUnsavedEdits("file", save);
  // Here no listener holds the page back: only the app hears of it.
  expect(told).toHaveBeenLastCalledWith(true);
  expect(await ask!()).toBe("unsaved");
  expect(save).not.toHaveBeenCalled();
  setUnsavedEdits("file", null);
  expect(await ask!()).toBe("saved");
});
