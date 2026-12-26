import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import { addUnsentText } from "./workSavers";

const PREFIX = "t3code:question-answers:v1:";
/** Nobody opens a question again after this long; its thread may be gone by then. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

// One item for each question card, so two windows never overwrite each other's answers.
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
});

function readSaved(): ReadonlyMap<string, typeof SavedAnswers.Type> {
  const saved = new Map<string, typeof SavedAnswers.Type>();
  let names: string[] = [];
  try {
    names = Object.keys(window.localStorage).filter((name) => name.startsWith(PREFIX));
  } catch {
    // Without storage the answers live in memory only, and the app asks before it restarts.
  }
  for (const name of names) {
    try {
      const entry = getLocalStorageItem(name, SavedAnswers);
      if (entry === null) continue;
      if (Date.now() - entry.savedAt > KEEP_MS) removeLocalStorageItem(name);
      else saved.set(name.slice(PREFIX.length), entry);
    } catch (error) {
      console.error("Could not read a saved answer.", error);
    }
  }
  return saved;
}

const atStart = readSaved();
const fromStart = <A>(select: (entry: typeof SavedAnswers.Type) => A) =>
  Object.fromEntries([...atStart].map(([key, entry]) => [key, select(entry)]));

/** Edited question answers, keyed by `userInputDraftKey`; suggested answers are not stored. */
export const usePendingUserInputAnswers = create<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>(() => fromStart(({ answers }) => answers));
export const usePendingUserInputQuestionIndex = create<Record<string, number>>(() =>
  fromStart(({ questionIndex }) => questionIndex),
);
const questionTexts = new Map(Object.entries(fromStart((entry) => entry.questionTexts)));

export const questionTextsOf = (key: string): Readonly<Record<string, string>> =>
  questionTexts.get(key) ?? {};

export function rememberQuestionTexts(
  key: string,
  questions: ReadonlyArray<{ readonly id: string; readonly question: string }>,
): void {
  questionTexts.set(key, Object.fromEntries(questions.map(({ id, question }) => [id, question])));
}

const unsaved = new Set<string>();

function save(key: string): void {
  const answers = usePendingUserInputAnswers.getState()[key];
  try {
    if (answers === undefined) {
      questionTexts.delete(key);
      removeLocalStorageItem(PREFIX + key);
    } else {
      setLocalStorageItem(
        PREFIX + key,
        {
          savedAt: Date.now(),
          questionIndex: usePendingUserInputQuestionIndex.getState()[key] ?? 0,
          questionTexts: questionTextsOf(key),
          answers: Object.fromEntries(
            Object.entries(answers).map(([id, { customAnswer, selectedOptionValues }]) => [
              id,
              {
                ...(customAnswer === undefined ? {} : { customAnswer }),
                ...(selectedOptionValues === undefined ? {} : { selectedOptionValues }),
              },
            ]),
          ),
        },
        SavedAnswers,
      );
    }
    unsaved.delete(key);
  } catch {
    if (answers === undefined) unsaved.delete(key);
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
  const without = <A>(entries: Record<string, A>) =>
    Object.fromEntries(Object.entries(entries).filter(([key]) => !key.startsWith(prefix)));
  usePendingUserInputAnswers.setState(without, true);
  usePendingUserInputQuestionIndex.setState(without, true);
}
