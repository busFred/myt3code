import type { OrchestrationV2QuestionContextPart } from "@t3tools/contracts/orchestrationV2";

export type ContextPiece =
  | Extract<OrchestrationV2QuestionContextPart, { readonly type: "markdown" }>
  | { readonly type: "page"; readonly title: string; readonly path: string };

const PAGE_LINE = /^\s*!\[([^\]]*)\]\(<?((?:\/|[A-Za-z]:[\\/])[^<>]*?\.html?)>?\)\s*$/i;
const FENCE = /^\s*(?:```|~~~)/;

const SHARED_CONTEXT_MAX_LENGTH = 400;
const PICTURE = /!\[[^\]]*\]\(|<img\b/i;

/**
 * Whether the part for all questions holds what belongs to single ones. The page beside a question
 * then stays the same for each of them, and the reader has to find the right place alone.
 */
export const isContextOfSeveralQuestions = (
  context: string | undefined,
  questions: ReadonlyArray<{ readonly context?: string | undefined }>,
) =>
  context !== undefined &&
  questions.length > 1 &&
  questions.every((question) => question.context === undefined) &&
  (context.length > SHARED_CONTEXT_MAX_LENGTH || PICTURE.test(context));

/** Splits a card's Markdown at the lines that show an HTML page as a picture. */
export function splitQuestionContext(markdown: string): ReadonlyArray<ContextPiece> {
  const pieces: Array<ContextPiece> = [];
  let text: Array<string> = [];
  let fenced = false;
  const endText = () => {
    const joined = text.join("\n").trim();
    if (joined !== "") pieces.push({ type: "markdown", markdown: joined });
    text = [];
  };
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const page = fenced ? null : PAGE_LINE.exec(line);
    if (page === null) {
      text.push(line);
      continue;
    }
    endText();
    pieces.push({ type: "page", title: page[1]!.trim() || "Page", path: page[2]! });
  }
  endText();
  return pieces;
}
