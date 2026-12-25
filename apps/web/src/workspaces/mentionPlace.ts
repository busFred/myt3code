import {
  type ComposerThreadTarget,
  composerTargetKey,
  readComposerDraftPrompt,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
} from "../composerDraftStore";
import { followRange, mentionReplacement, type TextRange } from "./mentionPlace.logic";

export interface MentionEdit extends TextRange {
  readonly text: string;
  readonly replacement: string;
}

export interface MentionComposer {
  /** Resolves when an input method has finished the letters it is composing. */
  readonly settled: () => Promise<void> | undefined;
  /** Makes the edit and keeps the caret where the user has it. */
  readonly apply: (edit: MentionEdit) => void;
}

// By draft; a chat open in two windows has a composer in each.
const composers = new Map<string, Set<MentionComposer>>();

export function registerMentionComposer(draftKey: string, composer: MentionComposer): () => void {
  const mounted = composers.get(draftKey) ?? new Set();
  composers.set(draftKey, mounted.add(composer));
  return () => {
    mounted.delete(composer);
    if (mounted.size === 0) composers.delete(draftKey);
  };
}

/**
 * Remembers where a mention stands in a draft while the user goes on: types, sends, or opens
 * another thread. Once the text is changed or gone, it stays gone, so the same text in a later
 * message is not taken for it.
 */
export function holdMentionPlace(target: ComposerThreadTarget, prompt: string, mention: TextRange) {
  const word = prompt.slice(mention.start, mention.end);
  let text = prompt;
  let range: TextRange | null = mention;
  const follow = () => {
    if (range === null) return;
    const now = readComposerDraftPrompt(target);
    if (now === text) return;
    range = now === null ? null : followRange(text, now, range);
    text = now ?? "";
  };
  const release = useComposerDraftStore.subscribe(follow);
  return {
    release,
    /** False when the mention is not there any more; then the draft is unchanged. */
    replace: async (link: string): Promise<boolean> => {
      const live = () => [
        ...(composers.get(composerTargetKey(resolveLiveComposerDraftTarget(target) ?? target)) ??
          []),
      ];
      await Promise.all(live().map((composer) => composer.settled()));
      follow();
      release();
      const draft = resolveLiveComposerDraftTarget(target);
      if (range === null || draft === null || text.slice(range.start, range.end) !== word) {
        return false;
      }
      const edit = mentionReplacement(text, range, link);
      if (edit === null) return false;
      for (const composer of live()) composer.apply({ ...edit, text });
      // No composer shows the draft, or it holds the answer to a question.
      if (readComposerDraftPrompt(draft) === text) {
        useComposerDraftStore
          .getState()
          .setPrompt(draft, text.slice(0, edit.start) + edit.replacement + text.slice(edit.end));
      }
      return true;
    },
  };
}
