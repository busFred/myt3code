import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  composerTargetKey,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "../composerDraftStore";
import { holdMentionPlace, type MentionEdit, registerMentionComposer } from "./mentionPlace";
import { followCaret } from "./mentionPlace.logic";

const HERE = EnvironmentId.make("here");
const LINK = "[notes.md](/code/notes/notes.md)";

/** A chat whose draft says `prompt`, with the first `@in` in it picked. */
function pick(prompt: string, id: string) {
  const chat = scopeThreadRef(HERE, ThreadId.make(id));
  const type = (text: string) => useComposerDraftStore.getState().setPrompt(chat, text);
  type(prompt);
  const start = prompt.indexOf("@in");
  return { chat, type, place: holdMentionPlace(chat, prompt, { start, end: start + 3 }) };
}

it.each([
  ["nothing typed since", "See @in", ["See @in"], `See ${LINK} `],
  ["typed on after it", "See @in", ["See @in ", "See @in and go"], `See ${LINK} and go`],
  ["typed before it", "See @in now", ["Please see @in now"], `Please see ${LINK} now`],
  ["a full stop after it", "See @in", ["See @in."], `See ${LINK}.`],
  ["the same text again before it", "@in", ["@in @in"], `${LINK} @in`],
])("puts the path where the mention stands: %s", async (_, prompt, edits, expected) => {
  const { chat, type, place } = pick(prompt, "insert");
  for (const edit of edits) type(edit);
  await expect(place.replace(LINK)).resolves.toBe(true);
  expect(readComposerDraftPrompt(chat)).toBe(expected);
});

it.each([
  ["it was deleted", ["See ", "See the index"]],
  ["it became another word", ["See @index"]],
  ["the message was sent and a new one says the same", ["", "See @in"]],
])("leaves the draft alone when %s", async (_, edits) => {
  const { chat, type, place } = pick("See @in", "gone");
  for (const edit of edits) type(edit);
  await expect(place.replace(LINK)).resolves.toBe(false);
  expect(readComposerDraftPrompt(chat)).toBe(edits.at(-1));
});

it("keeps both carets of a chat that is open in two windows, and other drafts", async () => {
  const other = pick("See @in", "other");
  const { chat, place } = pick("See @in and go", "two");
  const carets = [14, 2];
  const texts = ["See @in and go", "See @in and go"];
  const seen: Array<MentionEdit> = [];
  const stops = texts.map((_, index) =>
    registerMentionComposer(composerTargetKey(chat), {
      settled: () => undefined,
      apply: (edit) => {
        seen.push(edit);
        carets[index] = followCaret(carets[index]!, edit);
      },
    }),
  );
  await expect(place.replace(LINK)).resolves.toBe(true);
  for (const stop of stops) stop();
  other.place.release();

  expect(seen).toHaveLength(2);
  const text = readComposerDraftPrompt(chat)!;
  expect(text).toBe(`See ${LINK} and go`);
  expect(carets).toEqual([text.length, 2]);
  expect(readComposerDraftPrompt(other.chat)).toBe("See @in");
});
