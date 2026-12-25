import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";

import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "./composerDraftStore";
import { saveWork } from "./saveWork";

const thread = scopeThreadRef(EnvironmentId.make("environment-save"), ThreadId.make("thread-save"));
const type = (text: string) => useComposerDraftStore.getState().setPrompt(thread, text);
/** What a page that starts now would read back. */
const onDisk = () => localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) ?? "";

it("keeps text typed right before and right after the desktop app asks to save", async () => {
  type("typed a moment ago");
  // Without the save it is not there yet: drafts are written 300 ms after the typing.
  expect(onDisk()).not.toContain("typed a moment ago");
  expect(await saveWork()).toBe("saved");
  expect(onDisk()).toContain("typed a moment ago");
  // The window stays a little longer, and someone types on.
  type("typed a moment ago, and a last word");
  await Promise.resolve();
  expect(onDisk()).toContain("typed a moment ago, and a last word");
});

it("says so when the drafts cannot be written", async () => {
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  type("does not fit any more");
  expect(await saveWork()).toBe("failed");
});

it("leaves what only the user can save to the user", async () => {
  const hold = (event: Event) => event.preventDefault();
  window.addEventListener("beforeunload", hold);
  try {
    expect(await saveWork()).toBe("unsaved");
  } finally {
    window.removeEventListener("beforeunload", hold);
  }
});
