import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  setPendingUserInputCustomAnswer,
  type PendingUserInputQuestion,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  resolvedQuestionDraftKeys,
  userInputDraftKey,
  type ThreadRequestsResolved,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { firstRequestId } from "@t3tools/contracts/orchestrationV2";
import { getMessages, msg } from "gt-react";
import { movePendingKeys, pendingKeyOwners } from "./components/chat/pendingKeys";
import {
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  questionAttachmentDraftEnvironmentPrefix,
  useComposerDraftStore,
} from "./composerDraftStore";
import {
  cancelPreparingComposerImages,
  countPreparingComposerImages,
  getPreparingComposerImages,
  movePreparingComposerImagesToThread,
} from "./components/chat/preparingComposerImages";
import { releaseDraftAttachments } from "./lib/attachmentUploadQueue";
import {
  carryDisplacedCustomAnswerIntoPrompt,
  threadContextsReferencedByAnswer,
} from "./pendingUserInput";
import { hasActiveVoiceInputMatching } from "./speech/voiceInputSession";
import { readEnvironment } from "./state/environments";
import {
  questionTextsOf,
  rememberQuestionTexts,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "./questionAnswers";
import { toastManager } from "./components/ui/toast";

/** Open questions the user closed to write something else, keyed by `userInputDraftKey`. */
export const useSetAsideUserInputs = create<Record<string, true>>(() => ({}));

// Tracks pending question requests observed open so off-screen voice commits ignore requests
// that resolved after the user switched threads.
const trackedPendingUserInputRequests = new Set<string>();

export function trackPendingUserInputRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  questions: ReadonlyArray<{ readonly id: string; readonly question: string }> = [],
): void {
  const key = userInputDraftKey(environmentId, threadId, requestId);
  trackedPendingUserInputRequests.add(key);
  rememberQuestionTexts(key, questions);
}

/** Answers on their way to the server, by draft key, as they were sent. */
const sentAnswers = new Map<string, Readonly<Record<string, unknown>>>();

/** Call the result when the server refused them: another device's answer counts, not these. */
export function trackSentAnswers(key: string, answers: Readonly<Record<string, unknown>>) {
  sentAnswers.set(key, answers);
  return () => {
    if (sentAnswers.get(key) === answers) sentAnswers.delete(key);
  };
}

function pruneResolvedTrackedPendingRequests(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  pendingRequestIds: ReadonlyArray<string>,
): void {
  const threadPrefix = JSON.stringify([environmentId, threadId]).slice(0, -1);
  const pendingKeys = new Set(
    pendingRequestIds.map((requestId) => userInputDraftKey(environmentId, threadId, requestId)),
  );
  for (const key of trackedPendingUserInputRequests) {
    if (key.startsWith(threadPrefix) && !pendingKeys.has(key)) {
      trackedPendingUserInputRequests.delete(key);
    }
  }
}

function isPendingUserInputRequestLive(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
): boolean {
  return trackedPendingUserInputRequests.has(userInputDraftKey(environmentId, threadId, requestId));
}

/** True while any question in `requestId` (or a citation inside it) has an active voice input. */
export function hasActiveVoiceInputForQuestionRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  questions: ReadonlyArray<{ readonly id: string }>,
): boolean {
  const ownerKeys = new Set<string>(
    questions.map((question) =>
      questionAttachmentDraftId(environmentId, threadId, requestId, question.id),
    ),
  );
  const citationPrefixes = [...ownerKeys].map(
    (key) => `${JSON.stringify(["citation", key]).slice(0, -1)},`,
  );
  return hasActiveVoiceInputMatching(
    (ownerKey) =>
      ownerKeys.has(ownerKey) || citationPrefixes.some((prefix) => ownerKey.startsWith(prefix)),
  );
}

/** Reads the stored custom answer (or seeded initial answer) while the request is still pending. */
function readStoredPendingUserInputCustomAnswer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  question: Pick<PendingUserInputQuestion, "id" | "allowCustomAnswer" | "initialAnswer">,
): string | null {
  if (question.allowCustomAnswer === false) return null;
  if (!isPendingUserInputRequestLive(environmentId, threadId, requestId)) return null;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  const stored = usePendingUserInputAnswers.getState()[requestKey];
  if (stored && Object.hasOwn(stored, question.id)) {
    return stored[question.id]?.customAnswer ?? "";
  }
  return question.initialAnswer ?? "";
}

/** Writes a custom answer into the pending question store while the request is still pending. */
function writeStoredPendingUserInputCustomAnswer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  question: PendingUserInputQuestion,
  customAnswer: string,
): boolean {
  if (question.allowCustomAnswer === false) return false;
  if (!isPendingUserInputRequestLive(environmentId, threadId, requestId)) return false;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  usePendingUserInputAnswers.setState((existing) => ({
    ...existing,
    [requestKey]: {
      ...existing[requestKey],
      [question.id]: setPendingUserInputCustomAnswer(
        question,
        existing[requestKey]?.[question.id],
        customAnswer,
      ),
    },
  }));
  return true;
}

/** Persistent voice-draft adapter for a pending question answer stored in Zustand. */
export function createPendingUserInputVoicePersistentDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly question: PendingUserInputQuestion;
  readonly questionIndex: number;
  readonly onOpen: () => void;
}) {
  const { environmentId, threadId, requestId, question, questionIndex, onOpen } = input;
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  return {
    readStoredText: () =>
      readStoredPendingUserInputCustomAnswer(environmentId, threadId, requestId, question),
    commitStoredText: (text: string) => {
      writeStoredPendingUserInputCustomAnswer(environmentId, threadId, requestId, question, text);
    },
    open: () => {
      usePendingUserInputQuestionIndex.setState((existing) => ({
        ...existing,
        [requestKey]: questionIndex,
      }));
      onOpen();
    },
  };
}

function questionAttachmentDraftPrefix(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${questionAttachmentDraftEnvironmentPrefix(environmentId)}${encodeURIComponent(JSON.stringify(threadId))}-`;
}

export function questionAttachmentDraftId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
  questionId: string,
): DraftId {
  return DraftId.make(
    `${questionAttachmentDraftPrefix(environmentId, threadId)}${encodeURIComponent(JSON.stringify([firstRequestId(requestId), questionId]))}`,
  );
}

type OpenQuestionAttachmentDraft = {
  readonly draftId: DraftId;
  readonly requestKeys: ReadonlyArray<DraftId>;
};

const openQuestionDrafts = new Map<string, OpenQuestionAttachmentDraft>();

export function openQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
): OpenQuestionAttachmentDraft | null {
  return openQuestionDrafts.get(scopedThreadKey(threadRef)) ?? null;
}

export function countQuestionRequestAttachments(draftId: DraftId): number | null {
  for (const draft of openQuestionDrafts.values()) {
    if (draft.draftId === draftId) return countQuestionAttachments(draft.requestKeys);
  }
  return null;
}

export function trackOpenQuestionAttachmentDraft(
  threadRef: ScopedThreadRef,
  draft: OpenQuestionAttachmentDraft,
): () => void {
  const key = scopedThreadKey(threadRef);
  openQuestionDrafts.set(key, draft);
  return () => {
    if (openQuestionDrafts.get(key) === draft) openQuestionDrafts.delete(key);
  };
}

export const useQuestionAttachmentPreparation = create<{ counts: Record<string, number> }>(() => ({
  counts: {},
}));

export function countQuestionAttachments(keys: ReadonlyArray<DraftId>): number {
  const store = useComposerDraftStore.getState();
  const { counts } = useQuestionAttachmentPreparation.getState();
  return keys.reduce((total, key) => {
    const draft = store.getComposerDraft(key);
    return total + (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + (counts[key] ?? 0);
  }, 0);
}

// Setting a question's attachments aside or clearing it ends its slot, even when a later
// attachment reopens the same key; work held on the old slot must not land in the new one.
const preparationSlots = new Map<string, object>();

/** Reserves a question attachment slot for work that lands later, until it is released. */
export function holdQuestionAttachmentPreparation(key: DraftId) {
  let slot = preparationSlots.get(key);
  if (!slot) {
    slot = {};
    preparationSlots.set(key, slot);
  }
  const held = slot;
  let holding = true;
  changeQuestionAttachmentPreparation(key, 1);
  const owns = () => preparationSlots.get(key) === held;
  return {
    owns,
    release: () => {
      if (!holding) return;
      holding = false;
      if (owns()) changeQuestionAttachmentPreparation(key, -1);
    },
  };
}

function endQuestionAttachmentPreparation(key: DraftId): void {
  preparationSlots.delete(key);
  useQuestionAttachmentPreparation.setState(({ counts }) => {
    const next = { ...counts };
    delete next[key];
    return { counts: next };
  });
}

export function changeQuestionAttachmentPreparation(key: DraftId, delta: number): void {
  useQuestionAttachmentPreparation.setState((state) =>
    delta < 0 && !(key in state.counts)
      ? state
      : {
          counts: { ...state.counts, [key]: Math.max(0, (state.counts[key] ?? 0) + delta) },
        },
  );
}

/** Releases the draft's attachments except `keepIds`, which have moved to another draft. */
export function clearQuestionAttachmentDraft(
  key: DraftId,
  keepIds: ReadonlySet<string> = new Set(),
): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(key);
  if (draft) {
    releaseDraftAttachments([...draft.images, ...draft.files].filter(({ id }) => !keepIds.has(id)));
    for (const image of draft.images) {
      if (!keepIds.has(image.id) && image.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(image.previewUrl);
      }
    }
  }
  store.clearComposerContent(key);
  if (countPreparingComposerImages(key) > 0) cancelPreparingComposerImages(key);
  endQuestionAttachmentPreparation(key);
}

/**
 * Moves a draft's files and images (only `ids`, when given) to another draft and returns the
 * ids that arrived. One the destination has no room for, or already holds a copy of, is
 * released. Thread chips stay behind: an answer restored with undo still references them.
 */
export function moveDraftAttachments(
  from: ComposerThreadTarget,
  to: ComposerThreadTarget,
  ids?: ReadonlySet<string>,
): string[] {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(from);
  const wanted = ({ id }: { readonly id: string }) => ids === undefined || ids.has(id);
  const images = draft?.images.filter(wanted) ?? [];
  const files = draft?.files.filter(wanted) ?? [];
  const attachments = [...images, ...files];
  if (!draft || attachments.length === 0) return [];
  store.addImages(to, images);
  store.addFiles(to, files);
  const destination = useComposerDraftStore.getState().getComposerDraft(to);
  const arrived = new Set(
    [...(destination?.images ?? []), ...(destination?.files ?? [])].map(({ id }) => id),
  );
  // Only a mounted composer re-serializes images, so carry their saved copies for a reload.
  void store.appendPersistedAttachments(to, images, draft.persistedAttachments);
  releaseDraftAttachments(attachments.filter(({ id }) => !arrived.has(id)));
  store.removeMovedAttachments(from, new Set(attachments.map(({ id }) => id)));
  return attachments.filter(({ id }) => arrived.has(id)).map(({ id }) => id);
}

/** The files and images `draft` holds or is still compressing; each takes a send slot. */
function countDraftAttachments(draft: ComposerThreadTarget): number {
  const current = useComposerDraftStore.getState().getComposerDraft(draft);
  return (
    (current?.images.length ?? 0) +
    (current?.files.length ?? 0) +
    countPreparingComposerImages(composerTargetKey(draft))
  );
}

/**
 * An option replaced the question's custom answer, which can be attachments alone, so they
 * leave the question for `target`; left behind, they would be sent with the option.
 * Images still compressing land, under the ids returned, in the thread's own draft. A
 * destination without room for all of them would release the rest, so nothing moves: null.
 */
export function setQuestionAttachmentsAside(
  key: DraftId,
  target: ComposerThreadTarget,
  thread: ScopedThreadRef,
): string[] | null {
  const moving = countDraftAttachments(key);
  const preparing = countPreparingComposerImages(key);
  const { getComposerDraft } = useComposerDraftStore.getState();
  const sameDraft = getComposerDraft(target) === getComposerDraft(thread);
  const max = PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
  if (
    countDraftAttachments(target) + (sameDraft ? moving : moving - preparing) > max ||
    countDraftAttachments(thread) + (sameDraft ? moving : preparing) > max
  ) {
    return null;
  }
  const preparingIds = getPreparingComposerImages(key).map(({ id }) => id);
  if (preparingIds.length > 0) movePreparingComposerImagesToThread(key, thread);
  // Downloads in flight hold this slot too; ending it keeps them off the question.
  endQuestionAttachmentPreparation(key);
  return [...moveDraftAttachments(key, target), ...preparingIds];
}

/** Every place that holds something for a question's answer: its files, chips and pasted keys. */
const questionDraftOwners = () =>
  new Set([
    ...Object.keys(useComposerDraftStore.getState().draftsByThreadKey),
    ...Object.keys(useQuestionAttachmentPreparation.getState().counts),
    ...pendingKeyOwners(),
  ]);

/** Answered questions whose files wait for room in the message box, by draft key. */
const waitingForRoom = new Map<string, () => void>();

useComposerDraftStore.subscribe((state, before) => {
  if (waitingForRoom.size === 0 || state.draftsByThreadKey === before.draftsByThreadKey) return;
  // Trying again puts a question that still finds no room back on the list.
  const waiting = [...waitingForRoom.values()];
  waitingForRoom.clear();
  for (const tryAgain of waiting) tryAgain();
});

/**
 * Moves unsent answers to the thread's own draft (not a queued-message edit the composer may be
 * showing), each under its question, with the thread chips they reference and every file or image
 * attached to them. Returns the number of files that found no room there and stay behind.
 */
function moveAnswersToThreadDraft(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  wasSent: (questionId: string, text: string) => boolean = () => false,
): number {
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  const answers = usePendingUserInputAnswers.getState()[requestKey] ?? {};
  const texts = questionTextsOf(requestKey);
  const target = scopeThreadRef(environmentId, threadId);
  const owners = questionDraftOwners();
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const others = new Set(resolvedQuestionDraftKeys(owners, prefix, [requestId]));
  const own = [...owners].filter((key) => key.startsWith(prefix) && !others.has(key));
  const questionOf = new Map(
    [...new Set([...Object.keys(texts), ...Object.keys(answers)])].map(
      (questionId) =>
        [
          questionAttachmentDraftId(environmentId, threadId, requestId, questionId),
          questionId,
        ] as const,
    ),
  );
  for (const key of own) {
    if (!questionOf.has(DraftId.make(key))) questionOf.set(DraftId.make(key), "");
  }
  let leftBehind = 0;
  for (const [key, questionId] of questionOf) {
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(key);
    const typed = answers[questionId]?.customAnswer?.trim() ?? "";
    const customAnswer = wasSent(questionId, typed) ? "" : typed;
    const attachments = countDraftAttachments(key);
    const fits = countDraftAttachments(target) + attachments <= PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
    if (customAnswer !== "" || (attachments > 0 && fits)) {
      const question = texts[questionId]?.trim().replaceAll("\n", "\n> ");
      const text = [question ? `> ${question}` : "", customAnswer].filter(Boolean).join("\n\n");
      const prompt = store.getComposerDraft(target)?.prompt ?? "";
      store.setPrompt(target, carryDisplacedCustomAnswerIntoPrompt(prompt, text));
      store.addThreadContexts(
        target,
        threadContextsReferencedByAnswer(customAnswer, draft?.threadContexts ?? []),
        { appendReference: false },
      );
    }
    movePendingKeys(key, scopedThreadKey(target));
    if (!fits) {
      leftBehind += attachments;
      continue;
    }
    movePreparingComposerImagesToThread(key, target);
    moveDraftAttachments(key, target);
  }
  return leftBehind;
}

/** Hands a closed question's unsent answers to the message box and forgets it once all are there. */
function handOverAnswers(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  wasSent?: (questionId: string, text: string) => boolean,
  isRetry = false,
): void {
  const leftBehind = moveAnswersToThreadDraft(environmentId, threadId, requestId, wasSent);
  if (leftBehind === 0) {
    forgetQuestion(environmentId, threadId, requestId);
    return;
  }
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  sentAnswers.delete(requestKey);
  // The text has moved. An empty entry keeps the questions for the files, also over a restart.
  usePendingUserInputAnswers.setState({ [requestKey]: {} });
  waitingForRoom.set(requestKey, () =>
    handOverAnswers(environmentId, threadId, requestId, undefined, true),
  );
  if (isRetry) return;
  void getMessages().then((m) =>
    toastManager.add({
      type: "warning",
      title: m(msg("Some files of your reply wait for room")),
      description: m(
        msg(
          "The message box is full of attachments. They are added with their question once it has room.",
        ),
      ),
      data: { threadRef: scopeThreadRef(environmentId, threadId) },
    }),
  );
}

/** Read once for a thread, which can have many answered questions and seldom a draft for one. */
function questionsWithDrafts(environmentId: EnvironmentId, threadId: ThreadId) {
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const owners = [...questionDraftOwners()].filter((key) => key.startsWith(prefix));
  return (requestId: RuntimeRequestId) => {
    const key = userInputDraftKey(environmentId, threadId, requestId);
    return (
      key in usePendingUserInputAnswers.getState() ||
      key in usePendingUserInputQuestionIndex.getState() ||
      sentAnswers.has(key) ||
      resolvedQuestionDraftKeys(owners, prefix, [requestId]).length < owners.length
    );
  };
}

function forgetQuestion(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
): void {
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  const without = <A>(entries: Record<string, A>) => {
    if (!(requestKey in entries)) return entries;
    const { [requestKey]: _forgotten, ...rest } = entries;
    return rest;
  };
  usePendingUserInputAnswers.setState(without, true);
  usePendingUserInputQuestionIndex.setState(without, true);
  sentAnswers.delete(requestKey);
  const owners = questionDraftOwners();
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const others = new Set(resolvedQuestionDraftKeys(owners, prefix, [requestId]));
  for (const key of owners) {
    if (key.startsWith(prefix) && !others.has(key)) clearQuestionAttachmentDraft(DraftId.make(key));
  }
}

const answerTexts = (answer: unknown): ReadonlyArray<string> =>
  typeof answer === "string"
    ? [answer.trim()]
    : Array.isArray(answer)
      ? answer.flatMap(answerTexts)
      : typeof answer === "object" && answer !== null && "answers" in answer
        ? answerTexts(answer.answers)
        : [];

const sameAnswers = (sent: Readonly<Record<string, unknown>>, stored: unknown) => {
  const other = (stored ?? {}) as Readonly<Record<string, unknown>>;
  return [...new Set([...Object.keys(sent), ...Object.keys(other)])].every(
    (id) => JSON.stringify(answerTexts(sent[id])) === JSON.stringify(answerTexts(other[id])),
  );
};

/** Keeps a reply that is not the one the server has: another device or window answered first. */
function settleAnsweredQuestion(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  answers: ThreadRequestsResolved["answersByRequestId"] extends ReadonlyMap<unknown, infer A>
    ? A
    : never,
): void {
  const requestKey = userInputDraftKey(environmentId, threadId, requestId);
  const sent = sentAnswers.get(requestKey);
  if (sent === undefined || !sameAnswers(sent, answers)) {
    const stored: Readonly<Record<string, unknown>> = answers ?? {};
    handOverAnswers(environmentId, threadId, requestId, (questionId, text) =>
      answerTexts(stored[questionId]).includes(text),
    );
    return;
  }
  forgetQuestion(environmentId, threadId, requestId);
}

/** False only when it is known: a machine that is still connecting has not said. */
const canOpenAgain = (environmentId: EnvironmentId) => {
  const config = readEnvironment(environmentId)?.serverConfig;
  return config == null || config.environment.capabilities.questionReopen === true;
};

// Resolution can come from anywhere: another device, an interrupt, the turn ending, or a reload over
// drafts for requests resolved meanwhile. What was typed stays with a question that can be opened
// again; a thread that is only partly loaded can miss older questions, so those keep theirs too.
onThreadRequestsResolved((event) => {
  const { environmentId, threadId, pendingRequestIds, unansweredRequestIds } = event;
  pruneResolvedTrackedPendingRequests(environmentId, threadId, pendingRequestIds);
  if (!canOpenAgain(environmentId)) {
    for (const requestId of unansweredRequestIds) {
      handOverAnswers(environmentId, threadId, requestId);
    }
  }
  const holdsDraft = questionsWithDrafts(environmentId, threadId);
  for (const [requestId, answers] of event.answersByRequestId) {
    if (!holdsDraft(requestId)) continue;
    settleAnsweredQuestion(environmentId, threadId, requestId, answers);
  }
  useSetAsideUserInputs.setState(
    (existing) =>
      pruneResolvedUserInputDrafts(existing, environmentId, threadId, pendingRequestIds),
    true,
  );
});
