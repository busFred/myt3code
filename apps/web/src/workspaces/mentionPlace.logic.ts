export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** Where a piece of text is after one edit, or null when the edit touched it. */
export function followRange(before: string, after: string, range: TextRange): TextRange | null {
  const shortest = Math.min(before.length, after.length);
  let same = 0;
  while (same < shortest && before[same] === after[same]) same += 1;
  if (same >= range.end) return range;
  let sameEnd = 0;
  while (
    sameEnd < shortest - same &&
    before[before.length - 1 - sameEnd] === after[after.length - 1 - sameEnd]
  ) {
    sameEnd += 1;
  }
  if (before.length - sameEnd > range.start) return null;
  const moved = after.length - before.length;
  return { start: range.start + moved, end: range.end + moved };
}

/**
 * The edit that puts `link` in place of the mention, or null when letters were typed onto it and
 * it is another word now. A link is only read as one before a space.
 */
export function mentionReplacement(text: string, range: TextRange, link: string) {
  const rest = text.slice(range.end);
  if (/[\p{L}\p{N}_@/\\.-]$/u.test(text.slice(0, range.start))) return null;
  if (!/^[.,!?;:)]*(?:\s|$)/.test(rest)) return null;
  if (/^[.,!?;:)]/.test(rest)) return { ...range, replacement: link };
  return {
    start: range.start,
    end: rest.startsWith(" ") ? range.end + 1 : range.end,
    replacement: `${link} `,
  };
}

/** Where a caret or a selection's edge belongs after the edit. */
export function followCaret(caret: number, edit: TextRange & { readonly replacement: string }) {
  if (caret <= edit.start) return caret;
  const end = edit.start + edit.replacement.length;
  return caret <= edit.end ? end : caret - edit.end + end;
}
