import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { firstRequestId } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import { randomUUID } from "./lib/utils";
import { addUnsentText } from "./workSavers";

const PREFIX = "t3code:question-answers:v1:";
/** Nobody opens a question again after this long; its thread may be gone by then. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

/** A question keeps its key, whichever time it was opened. */
export const questionDraftKey = (
  environmentId: string,
  threadId: string | null,
  requestId: string | undefined,
): string =>
  userInputDraftKey(
    environmentId,
    threadId,
    requestId === undefined ? undefined : firstRequestId(requestId),
  );

const SentAnswer = Schema.Struct({
  answers: Schema.Record(Schema.String, Schema.Unknown),
  /** What was typed for each question then; the answer can put it in other words. */
  typed: Schema.Record(Schema.String, Schema.String),
  /** The upload of each file, by the id the file has in its draft. */
  uploads: Schema.Record(Schema.String, Schema.String),
  /** The server said it took this very answer. */
  accepted: Schema.optionalKey(Schema.Boolean),
});
export type SentAnswer = typeof SentAnswer.Type;

const SavedAnswers = Schema.Struct({
  savedAt: Schema.Finite,
  questionIndex: Schema.Int,
  /** By question id: an answer that moves away from its card takes its question along. */
  questionTexts: Schema.Record(Schema.String, Schema.String),
  answers: Schema.Record(
    Schema.String,
    Schema.Struct({
      customAnswer: Schema.optionalKey(Schema.String),
      selectedOptionValues: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  /** On its way to the server, which may have it although nobody heard so. */
  sent: Schema.optionalKey(SentAnswer),
  /** The question is answered; its files wait for room in the message box. */
  waitsForRoom: Schema.optionalKey(Schema.Boolean),
});
type SavedAnswers = typeof SavedAnswers.Type;

// Each loaded page saves under a name of its own, so two tabs never overwrite each other's reply.
const PAGE = randomUUID();
const itemName = (key: string) => `${PREFIX}${key}#${PAGE}`;
/** What this page's reply was made from, by draft key: item name and its text when it was read. */
const readItems = new Map<string, Map<string, string>>();

/** Both replies of two tabs, the newer one first. A text the other already has is not repeated. */
function mergeSaved(newer: SavedAnswers, older: SavedAnswers): SavedAnswers {
  const answers = { ...older.answers, ...newer.answers };
  for (const [id, { customAnswer }] of Object.entries(older.answers)) {
    const other = customAnswer?.trim() ?? "";
    const own = newer.answers[id]?.customAnswer?.trim() ?? "";
    if (other === "" || own.includes(other)) continue;
    answers[id] = {
      customAnswer: own === "" || other.includes(own) ? other : `${own}\n\n${other}`,
    };
  }
  const sent = newer.sent ?? older.sent;
  return {
    ...newer,
    questionTexts: { ...older.questionTexts, ...newer.questionTexts },
    answers,
    ...(sent === undefined ? {} : { sent }),
    ...(newer.waitsForRoom || older.waitsForRoom ? { waitsForRoom: true } : {}),
  };
}

function readSaved(): ReadonlyMap<string, SavedAnswers> {
  const found: Array<{ readonly key: string; readonly entry: SavedAnswers }> = [];
  let names: string[] = [];
  try {
    names = Object.keys(window.localStorage).filter((name) => name.startsWith(PREFIX));
  } catch {
    // Without storage the answers live in memory only, and the app asks before it restarts.
  }
  for (const name of names) {
    try {
      const text = window.localStorage.getItem(name);
      const entry = getLocalStorageItem(name, SavedAnswers);
      if (entry === null || text === null) continue;
      if (Date.now() - entry.savedAt > KEEP_MS && entry.waitsForRoom !== true) {
        removeLocalStorageItem(name);
        continue;
      }
      const key = name.slice(PREFIX.length, name.lastIndexOf("]") + 1);
      found.push({ key, entry });
      readItems.set(key, (readItems.get(key) ?? new Map()).set(name, text));
    } catch (error) {
      console.error("Could not read a saved answer.", error);
    }
  }
  const saved = new Map<string, SavedAnswers>();
  for (const { key, entry } of found.toSorted((a, b) => b.entry.savedAt - a.entry.savedAt)) {
    const newer = saved.get(key);
    saved.set(key, newer === undefined ? entry : mergeSaved(newer, entry));
  }
  return saved;
}

const atStart = readSaved();
const fromStart = <A>(select: (entry: SavedAnswers) => A | undefined): Record<string, A> =>
  Object.fromEntries(
    [...atStart].flatMap(([key, entry]) => {
      const value = select(entry);
      return value === undefined ? [] : [[key, value] as const];
    }),
  );

/** Edited question answers, keyed by `questionDraftKey`; suggested answers are not stored. */
export const usePendingUserInputAnswers = create<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>(() => fromStart(({ answers }) => answers));
export const usePendingUserInputQuestionIndex = create<Record<string, number>>(() =>
  fromStart(({ questionIndex }) => questionIndex),
);
const questionTexts = new Map(Object.entries(fromStart((entry) => entry.questionTexts)));
const sentAnswers = new Map(Object.entries(fromStart(({ sent }) => sent)));
const waitsForRoom = new Set(Object.keys(fromStart((entry) => entry.waitsForRoom)));

export const questionTextsOf = (key: string): Readonly<Record<string, string>> =>
  questionTexts.get(key) ?? {};

export function rememberQuestionTexts(
  key: string,
  questions: ReadonlyArray<{ readonly id: string; readonly question: string }>,
): void {
  questionTexts.set(key, Object.fromEntries(questions.map(({ id, question }) => [id, question])));
}

export const sentAnswerOf = (key: string): SentAnswer | undefined => sentAnswers.get(key);
export const answersWaitingForRoom = (): ReadonlyArray<string> => [...waitsForRoom];

export function setSentAnswer(key: string, sent: SentAnswer | null): void {
  if (sent === null) sentAnswers.delete(key);
  else sentAnswers.set(key, sent);
  save(key);
}

export function setWaitsForRoom(key: string): void {
  waitsForRoom.add(key);
  save(key);
}

/** Drops what is kept for a question, here and in storage. Its files are not in here. */
export function forgetQuestionAnswers(key: string): void {
  sentAnswers.delete(key);
  waitsForRoom.delete(key);
  const without = <A>(entries: Record<string, A>) => {
    if (!(key in entries)) return entries;
    const { [key]: _forgotten, ...rest } = entries;
    return rest;
  };
  usePendingUserInputQuestionIndex.setState(without, true);
  usePendingUserInputAnswers.setState(without, true);
  questionTexts.delete(key);
  save(key);
}

const unsaved = new Set<string>();

function save(key: string): void {
  const answers = usePendingUserInputAnswers.getState()[key];
  const sent = sentAnswers.get(key);
  const isGone = answers === undefined && sent === undefined && !waitsForRoom.has(key);
  try {
    if (isGone) {
      removeLocalStorageItem(itemName(key));
    } else {
      setLocalStorageItem(
        itemName(key),
        {
          savedAt: Date.now(),
          questionIndex: usePendingUserInputQuestionIndex.getState()[key] ?? 0,
          questionTexts: questionTextsOf(key),
          answers: Object.fromEntries(
            Object.entries(answers ?? {}).map(([id, { customAnswer, selectedOptionValues }]) => [
              id,
              {
                ...(customAnswer === undefined ? {} : { customAnswer }),
                ...(selectedOptionValues === undefined ? {} : { selectedOptionValues }),
              },
            ]),
          ),
          ...(sent === undefined ? {} : { sent }),
          ...(waitsForRoom.has(key) ? { waitsForRoom: true } : {}),
        },
        SavedAnswers,
      );
    }
    // Written on in another tab since, an item is a reply of its own and stays.
    for (const [name, text] of readItems.get(key) ?? []) {
      if (window.localStorage.getItem(name) === text) removeLocalStorageItem(name);
    }
    readItems.delete(key);
    unsaved.delete(key);
  } catch {
    if (isGone) unsaved.delete(key);
    else unsaved.add(key);
  }
}

const saveChanged = (now: Record<string, unknown>, before: Record<string, unknown>) => {
  for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
    if (now[key] !== before[key]) save(key);
  }
};
usePendingUserInputAnswers.subscribe(saveChanged);
usePendingUserInputQuestionIndex.subscribe(saveChanged);

// Only what storage refused can be lost by a restart.
addUnsentText(() => {
  for (const key of unsaved) save(key);
  return unsaved.size > 0;
});

export function clearQuestionAnswersEnvironment(environmentId: EnvironmentId): void {
  const prefix = `${JSON.stringify([environmentId]).slice(0, -1)},`;
  for (const key of new Set([
    ...Object.keys(usePendingUserInputAnswers.getState()),
    ...Object.keys(usePendingUserInputQuestionIndex.getState()),
    ...sentAnswers.keys(),
    ...waitsForRoom,
  ])) {
    if (key.startsWith(prefix)) forgetQuestionAnswers(key);
  }
}
