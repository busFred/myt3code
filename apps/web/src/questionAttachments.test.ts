import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  ApprovalRequestId,
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  countPreparingComposerImages,
} from "./components/chat/preparingComposerImages";
import { DraftId, queuedRunEditDraftId, useComposerDraftStore } from "./composerDraftStore";
import { threadContextReference } from "./lib/composerContextRecords";
import {
  createPendingUserInputVoicePersistentDraft,
  questionAttachmentDraftId,
  changeQuestionAttachmentPreparation,
  clearQuestionAttachmentDraft,
  holdQuestionAttachmentPreparation,
  setQuestionAttachmentsAside,
  trackPendingUserInputRequest,
  useQuestionAttachmentPreparation,
  trackSentAnswer,
} from "./questionAttachments";
import {
  questionDraftKey,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "./questionAnswers";

const release = vi.hoisted(() => vi.fn());
vi.mock("./lib/attachmentUploadQueue", () => ({ releaseDraftAttachments: release }));
const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const requestId = ApprovalRequestId.make("request-1");
beforeEach(() => {
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useQuestionAttachmentPreparation.setState({ counts: {} });
  usePendingUserInputAnswers.setState({}, true);
  usePendingUserInputQuestionIndex.setState({}, true);
  release.mockClear();
});
it("keeps question files separate from the normal draft and other questions", () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const store = useComposerDraftStore.getState();
  const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
  store.setPrompt({ environmentId, threadId }, "Unsent prompt");
  const image = {
    type: "image" as const,
    id: "image-1",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:question-image",
    file: new File(["image"], "image.png", { type: "image/png" }),
  };
  store.addImages(first, [image]);
  store.addFiles(second, [
    {
      type: "file",
      id: "file-1",
      name: "spec.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["spec"], "spec.txt", { type: "text/plain" }),
    },
  ]);
  changeQuestionAttachmentPreparation(first, 1);
  expect(store.getComposerDraft(first)?.images).toHaveLength(1);
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  clearQuestionAttachmentDraft(first);
  expect(store.getComposerDraft(first)).toBeNull();
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  expect(store.getComposerDraft({ environmentId, threadId })?.prompt).toBe("Unsent prompt");
  expect(useQuestionAttachmentPreparation.getState().counts[first]).toBeUndefined();
  expect(release).toHaveBeenCalledWith([image]);
  expect(revoke).toHaveBeenCalledWith(image.previewUrl);
  revoke.mockRestore();
});

it("keeps a download held before its attachments were set aside out of the next answer", () => {
  const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const stale = holdQuestionAttachmentPreparation(key);
  expect(
    setQuestionAttachmentsAside(key, { environmentId, threadId }, { environmentId, threadId }),
  ).toEqual([]);
  const current = holdQuestionAttachmentPreparation(key);

  expect(stale.owns()).toBe(false);
  stale.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key]).toBe(1);
  expect(current.owns()).toBe(true);
  current.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key] ?? 0).toBe(0);
});

// Finished attachments go to the composer's draft and images still preparing to the thread's, so
// each needs room only for its share, unless both are one draft, as on a draft thread's route.
it.each([
  { target: "queued edit", full: "queued edit", ready: 1, preparing: 1, setAside: true },
  { target: "queued edit", full: "thread", ready: 2, preparing: 0, setAside: true },
  { target: "draft thread", full: "draft thread", ready: 1, preparing: 1, setAside: false },
] as const)(
  "answering from a $target while the $full is one short of the limit sets aside: $setAside",
  ({ target, full, ready, preparing, setAside }) => {
    const store = useComposerDraftStore.getState();
    const thread = { environmentId, threadId };
    const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
    onTestFinished(() => {
      cancelPreparingComposerImages(key);
      cancelPreparingComposerImages(scopedThreadKey(thread));
    });
    const draftThread = DraftId.make("draft-1");
    if (target === "draft thread") {
      store.setProjectDraftThreadId(
        scopeProjectRef(environmentId, ProjectId.make("project-1")),
        draftThread,
        { threadId },
      );
    }
    const drafts = {
      thread,
      "queued edit": queuedRunEditDraftId(thread, "run-1"),
      "draft thread": draftThread,
    };
    const file = (id: string) => ({
      type: "file" as const,
      id,
      name: `${id}.txt`,
      mimeType: "text/plain",
      sizeBytes: 1,
      file: new File(["x"], `${id}.txt`, { type: "text/plain" }),
    });
    const filler = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, i) =>
      file(`filler-${i}`),
    );
    store.addFiles(drafts[full], filler);
    const readyIds = Array.from({ length: ready }, (_, i) => `ready-${i}`);
    store.addFiles(key, readyIds.map(file));
    const preparingIds = Array.from({ length: preparing }, (_, i) => `preparing-${i}`);
    addPreparingComposerImages(
      key,
      preparingIds.map((id) => ({
        id,
        name: `${id}.png`,
        file: new File(["p"], id),
        hidden: false,
      })),
    );

    expect(setQuestionAttachmentsAside(key, drafts[target], thread)).toEqual(
      setAside ? [...readyIds, ...preparingIds] : null,
    );
    const landed = store.getComposerDraft(drafts[target])?.files.map(({ id }) => id) ?? [];
    expect(landed.filter((id) => id.startsWith("ready-"))).toEqual(setAside ? readyIds : []);
    expect(countPreparingComposerImages(scopedThreadKey(thread))).toBe(setAside ? preparing : 0);
  },
);

it("clears attachment drafts for requests the thread resolved, wherever they were answered", () => {
  const store = useComposerDraftStore.getState();
  const pending = RuntimeRequestId.make("pending");
  const resolved = RuntimeRequestId.make("resolved");
  const otherThread = ThreadId.make("thread-2");
  const keep = questionAttachmentDraftId(environmentId, threadId, pending, "first");
  const drop = questionAttachmentDraftId(environmentId, threadId, resolved, "first");
  const elsewhere = questionAttachmentDraftId(environmentId, otherThread, resolved, "first");
  for (const key of [keep, drop, elsewhere]) store.setPrompt(key, "Answer context");
  changeQuestionAttachmentPreparation(drop, 1);
  usePendingUserInputAnswers.setState({
    [questionDraftKey(environmentId, threadId, resolved)]: { first: { customAnswer: "Sent" } },
  });

  // The thread's projection synchronizes with only `pending` left, e.g. after
  // `resolved` was answered on another device while no composer showed it.
  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([
    { id: pending, status: "pending" },
    { id: resolved, status: "resolved", answers: { first: "Sent" } },
  ]);

  expect(store.getComposerDraft(keep)?.prompt).toBe("Answer context");
  expect(store.getComposerDraft(drop)).toBeNull();
  expect(store.getComposerDraft(elsewhere)?.prompt).toBe("Answer context");
  expect(useQuestionAttachmentPreparation.getState().counts[drop]).toBeUndefined();
  // An answered question's text was sent, so it does not come back as a draft.
  expect(store.getComposerDraft({ environmentId, threadId })).toBeNull();
  expect(usePendingUserInputAnswers.getState()).toEqual({});
});

it.each(["cancelled", "expired"] as const)(
  "keeps a typed answer with its question when that is %s, for when it is opened again",
  (status) => {
    const request = RuntimeRequestId.make("closed");
    const key = questionDraftKey(environmentId, threadId, request);
    usePendingUserInputAnswers.setState({ [key]: { first: { customAnswer: "Half" } } });

    makeThreadRequestsResolvedAnnouncer(environmentId, threadId)([{ id: request, status }]);

    expect(usePendingUserInputAnswers.getState()[key]?.first?.customAnswer).toBe("Half");
    expect(useComposerDraftStore.getState().getComposerDraft({ environmentId, threadId })).toBe(
      null,
    );
  },
);

it("drops an answer once the server has it, though it was sent in other words", () => {
  const key = questionDraftKey(environmentId, threadId, requestId);
  usePendingUserInputAnswers.setState({ [key]: { first: { customAnswer: "See @thread" } } });
  trackSentAnswer(key, { first: "See [thread](t3://thread)" }, {})(true);

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([
    {
      id: RuntimeRequestId.make(requestId),
      status: "resolved",
      answers: { first: "See [thread](t3://thread)" },
    },
  ]);

  expect(usePendingUserInputAnswers.getState()).toEqual({});
  expect(useComposerDraftStore.getState().getComposerDraft({ environmentId, threadId })).toBe(null);
});

it("moves an unsent reply with its question to the thread draft when another device answered first", () => {
  const store = useComposerDraftStore.getState();
  const request = RuntimeRequestId.make("stopped");
  const reference = threadContextRecord(
    { environmentId, threadId: ThreadId.make("reference-thread") },
    "Reference work",
  );
  const answer = `Purple, like ${formatInlineContextReference(threadContextReference(reference))}`;
  store.setPrompt({ environmentId, threadId }, "Earlier draft");
  const questionDraft = questionAttachmentDraftId(environmentId, threadId, request, "first");
  store.setThreadContexts(questionDraft, [reference]);
  store.addFiles(questionDraft, [
    {
      type: "file",
      id: "notes",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
      file: new File(["notes"], "notes.txt", { type: "text/plain" }),
    },
  ]);
  const photo = {
    type: "image" as const,
    id: "photo",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:photo",
    file: new File(["photo"], "photo.png", { type: "image/png" }),
  };
  store.addImages(questionDraft, [photo]);
  const savedPhoto = {
    id: "photo",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 5,
    dataUrl: "data:image/png;base64,cGhvdG8=",
  };
  void store.syncPersistedAttachments(questionDraft, [savedPhoto]);
  usePendingUserInputAnswers.setState({
    [questionDraftKey(environmentId, threadId, request)]: {
      first: { customAnswer: answer },
      second: { customAnswer: "  " },
      third: { customAnswer: "Also this" },
    },
  });

  trackPendingUserInputRequest(environmentId, threadId, request, [
    { id: "first", question: "Which color?" },
    { id: "third", question: "Anything else?" },
  ]);
  trackSentAnswer(
    questionDraftKey(environmentId, threadId, request),
    { first: answer },
    { notes: "upload-notes", photo: "upload-photo" },
  )(false);

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: request, status: "resolved", answers: { first: "Red", second: "Yes" } }]);

  expect(store.getComposerDraft({ environmentId, threadId })).toMatchObject({
    prompt: `Earlier draft\n\n> Which color?\n\n${answer}\n\n> Anything else?\n\nAlso this`,
    threadContexts: [reference],
    files: [expect.objectContaining({ name: "notes.txt" })],
    images: [expect.objectContaining({ id: "photo" })],
    persistedAttachments: [savedPhoto],
  });
  expect(usePendingUserInputAnswers.getState()).toEqual({});
});

it("persists question voice drafts while pending and stops writing once resolved", () => {
  const request = RuntimeRequestId.make("voice-question");
  const requestKey = questionDraftKey(environmentId, threadId, request);
  const question = {
    id: "q2",
    options: [{ label: "Option A", value: "a" }],
    initialAnswer: "seed",
  };
  const onOpen = vi.fn();
  trackPendingUserInputRequest(environmentId, threadId, request);
  const draft = createPendingUserInputVoicePersistentDraft({
    environmentId,
    threadId,
    requestId: request,
    question,
    questionIndex: 1,
    onOpen,
  });

  expect(draft.readStoredText()).toBe("seed");
  usePendingUserInputAnswers.setState({
    [requestKey]: { q2: { customAnswer: "", selectedOptionValues: ["a"] } },
  });
  expect(draft.readStoredText()).toBe("");
  draft.commitStoredText("dictated answer");
  expect(usePendingUserInputAnswers.getState()[requestKey]?.q2).toEqual({
    customAnswer: "dictated answer",
  });

  draft.open();
  expect(usePendingUserInputQuestionIndex.getState()[requestKey]).toBe(1);
  expect(onOpen).toHaveBeenCalledOnce();

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: request, status: "resolved", answers: {} }]);
  expect(draft.readStoredText()).toBeNull();
  draft.commitStoredText("ignored after resolved announcement");
  expect(usePendingUserInputAnswers.getState()[requestKey]).toBeUndefined();
});

it("keeps the files of a reply that find no room in the message box until there is some", () => {
  const store = useComposerDraftStore.getState();
  const thread = { environmentId, threadId };
  const request = RuntimeRequestId.make("no-room");
  const file = (id: string) => ({
    type: "file" as const,
    id,
    name: `${id}.txt`,
    mimeType: "text/plain",
    sizeBytes: 1,
    file: new File(["x"], `${id}.txt`, { type: "text/plain" }),
  });
  store.addFiles(
    thread,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, i) => file(`other-${i}`)),
  );
  const questionDraft = questionAttachmentDraftId(environmentId, threadId, request, "first");
  store.addFiles(questionDraft, [file("mine")]);
  trackPendingUserInputRequest(environmentId, threadId, request, [
    { id: "first", question: "Which color?" },
  ]);
  usePendingUserInputAnswers.setState({
    [questionDraftKey(environmentId, threadId, request)]: { first: { customAnswer: "Purple" } },
  });

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: request, status: "resolved", answers: { first: "Red" } }]);

  expect(store.getComposerDraft(thread)?.prompt).toBe("> Which color?\n\nPurple");
  expect(store.getComposerDraft(questionDraft)?.files.map(({ id }) => id)).toEqual(["mine"]);
  expect(release).not.toHaveBeenCalled();

  // The full message was sent.
  store.clearComposerContent(thread);

  expect(store.getComposerDraft(thread)).toMatchObject({
    prompt: "> Which color?",
    files: [expect.objectContaining({ id: "mine" })],
  });
  expect(store.getComposerDraft(questionDraft)).toBeNull();
  expect(usePendingUserInputAnswers.getState()).toEqual({});
});

const textFile = (id: string, name: string) => ({
  type: "file" as const,
  id,
  name,
  mimeType: "text/plain",
  sizeBytes: 3,
  file: new File([id.slice(0, 3)], name, { type: "text/plain" }),
});
const answered = (
  request: RuntimeRequestId,
  answers: Record<string, string>,
  answerUploadIds?: ReadonlyArray<string>,
) =>
  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([
    {
      id: request,
      status: "resolved",
      answers,
      ...(answerUploadIds === undefined ? {} : { answerUploadIds }),
    },
  ]);
const boxFiles = () =>
  useComposerDraftStore
    .getState()
    .getComposerDraft({ environmentId, threadId })
    ?.files.map(({ id }) => id) ?? [];

// Another device sent the same words with a file of its own, and that answer came first.
it.each([{ named: ["upload-theirs"] }, { named: undefined }])(
  "keeps the file of an answer the server refused, with the accepted uploads $named",
  ({ named }) => {
    const request = RuntimeRequestId.make("same-words");
    const store = useComposerDraftStore.getState();
    store.addFiles(questionAttachmentDraftId(environmentId, threadId, request, "first"), [
      textFile("mine", "mine.txt"),
    ]);
    const key = questionDraftKey(environmentId, threadId, request);
    usePendingUserInputAnswers.setState({ [key]: { first: { customAnswer: "See this" } } });
    const settled = trackSentAnswer(key, { first: "See this" }, { mine: "upload-mine" });

    answered(request, { first: "See this" }, named);
    settled(false);

    expect(boxFiles()).toEqual(["mine"]);
    expect(release).not.toHaveBeenCalled();
  },
);

it("drops the files of its own answer, also when an older server does not name them", () => {
  const store = useComposerDraftStore.getState();
  for (const named of [["upload-mine"], undefined]) {
    const request = RuntimeRequestId.make(`own-${named?.length ?? 0}`);
    const draft = questionAttachmentDraftId(environmentId, threadId, request, "first");
    store.addFiles(draft, [textFile("mine", "mine.txt"), textFile("later", "later.txt")]);
    const settled = trackSentAnswer(
      questionDraftKey(environmentId, threadId, request),
      { first: "" },
      { mine: "upload-mine" },
    );
    answered(request, { first: "" }, named);
    settled(true);
    // Attached after the answer went out.
    expect(boxFiles()).toEqual(["later"]);
    expect(store.getComposerDraft(draft)).toBeNull();
    store.clearComposerContent({ environmentId, threadId });
  }
});

it("knows after a restart that the server had the file, though nobody heard so", () => {
  const request = RuntimeRequestId.make("lost-word");
  const draft = questionAttachmentDraftId(environmentId, threadId, request, "first");
  useComposerDraftStore.getState().addFiles(draft, [textFile("mine", "mine.txt")]);
  trackSentAnswer(
    questionDraftKey(environmentId, threadId, request),
    { first: "" },
    { mine: "upload-mine" },
  )(false);

  answered(request, { first: "Attached file" }, ["upload-mine"]);

  expect(boxFiles()).toEqual([]);
  expect(useComposerDraftStore.getState().getComposerDraft(draft)).toBeNull();
});

it("moves a file beside another one of the same name and size", () => {
  const request = RuntimeRequestId.make("same-name");
  const store = useComposerDraftStore.getState();
  store.addFiles({ environmentId, threadId }, [textFile("yes", "notes.txt")]);
  store.addFiles(questionAttachmentDraftId(environmentId, threadId, request, "first"), [
    textFile("no!", "notes.txt"),
  ]);

  answered(request, { first: "Red" });

  expect(boxFiles()).toEqual(["yes", "no!"]);
  expect(release).not.toHaveBeenCalled();
});
