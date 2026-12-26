import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const KEY = JSON.stringify(["machine", "thread", "request"]);

/** Its keys are the item names, as in a browser. */
class PageStorage {
  getItem(name: string): string | null {
    return (this as unknown as Record<string, string>)[name] ?? null;
  }
  setItem(name: string, value: string) {
    Object.assign(this, { [name]: value });
  }
  removeItem(name: string) {
    Reflect.deleteProperty(this, name);
  }
}

beforeEach(() => {
  const localStorage = new PageStorage();
  vi.stubGlobal("localStorage", localStorage);
  const location = new URL("http://localhost/");
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage, location }));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** The same storage, read by a page that was just loaded. */
const openPage = () => {
  vi.resetModules();
  return import("./questionAnswers");
};

it("still has a typed answer after the page is loaded again, until the answer is gone", async () => {
  const page = await openPage();
  page.usePendingUserInputAnswers.setState({ [KEY]: { first: { customAnswer: "Half" } } });
  page.usePendingUserInputQuestionIndex.setState({ [KEY]: 1 });

  const reloaded = await openPage();
  expect(reloaded.usePendingUserInputAnswers.getState()[KEY]?.first?.customAnswer).toBe("Half");
  expect(reloaded.usePendingUserInputQuestionIndex.getState()[KEY]).toBe(1);

  reloaded.forgetQuestionAnswers(KEY);
  expect((await openPage()).usePendingUserInputAnswers.getState()).toEqual({});
});

it("counts an answer as unsaved only while storage refuses it", async () => {
  const { usePendingUserInputAnswers } = await openPage();
  const { holdsUnsentText } = await import("./workSavers");
  const refuses = vi.spyOn(PageStorage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  usePendingUserInputAnswers.setState({ [KEY]: { first: { customAnswer: "Half" } } });
  expect(holdsUnsentText()).toBe(true);

  refuses.mockRestore();
  expect(holdsUnsentText()).toBe(false);
});

it("keeps the replies of two tabs that had the same card open, the newer one first", async () => {
  const one = await openPage();
  const two = await openPage();
  const type = (tab: typeof one, customAnswer: string) =>
    tab.usePendingUserInputAnswers.setState({ [KEY]: { first: { customAnswer } } });
  vi.setSystemTime(1_000_000);
  type(one, "From one");
  vi.setSystemTime(1_001_000);
  type(two, "From two");
  vi.setSystemTime(1_002_000);
  type(one, "From one, longer");

  const later = await openPage();
  const reply = () => later.usePendingUserInputAnswers.getState()[KEY]?.first?.customAnswer;
  expect(reply()).toBe("From one, longer\n\nFrom two");

  // What it was made from is replaced, so nothing is there twice the next time.
  type(later, "Both");
  const last = await openPage();
  expect(last.usePendingUserInputAnswers.getState()[KEY]?.first?.customAnswer).toBe("Both");
});

it("moves a file that waited for room after a restart, without its thread being loaded", async () => {
  const machine = EnvironmentId.make("machine");
  const thread = { environmentId: machine, threadId: ThreadId.make("thread") };
  const file = (id: string) => ({
    type: "file" as const,
    id,
    name: `${id}.txt`,
    mimeType: "text/plain",
    sizeBytes: 1,
    file: new File(["x"], `${id}.txt`),
    uploadedAttachmentId: `upload-${id}`,
    uploadEnvironmentId: machine,
  });
  const openApp = async () => {
    const answers = await openPage();
    const { flushComposerDrafts, useComposerDraftStore } = await import("./composerDraftStore");
    const { questionAttachmentDraftId } = await import("./questionAttachments");
    const card = questionAttachmentDraftId(machine, thread.threadId, "request", "first");
    return { answers, flushComposerDrafts, store: useComposerDraftStore.getState(), card };
  };
  const before = await openApp();
  before.store.addFiles(
    thread,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, i) => file(`other-${i}`)),
  );
  before.store.addFiles(before.card, [file("mine")]);
  before.answers.rememberQuestionTexts(KEY, [{ id: "first", question: "Which color?" }]);
  before.answers.setWaitsForRoom(KEY);
  before.flushComposerDrafts();

  const { answers, store, card } = await openApp();
  await Promise.resolve();
  expect(answers.answersWaitingForRoom()).toEqual([KEY]);
  expect(store.getComposerDraft(card)?.files.map(({ id }) => id)).toEqual(["mine"]);

  store.removeFile(thread, "other-0");

  expect(store.getComposerDraft(thread)?.files.some(({ id }) => id === "mine")).toBe(true);
  expect(store.getComposerDraft(thread)?.prompt).toContain("> Which color?");
  expect(store.getComposerDraft(card)).toBeNull();
  expect(answers.answersWaitingForRoom()).toEqual([]);
});
