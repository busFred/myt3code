import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { OrchestrationV2QuestionContextPart } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readHtmlRenderReference } from "@t3tools/shared/htmlRender";
import { T, useGT, useMessages, Var } from "gt-react";
import { memo } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import type { PendingUserInput } from "~/session-logic";
import { formatWeekdayTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

type Question = PendingUserInput["questions"][number];

/** Whether a card has more to show for this question than the question and its answers. */
export const hasQuestionContext = (prompt: PendingUserInput, question: Question | null) =>
  Boolean(prompt.context?.length || prompt.replies?.length || question?.context?.length);

/** "asked Thu 23:12, 9h ago" */
export function QuestionAskedAt({ createdAt }: { readonly createdAt: string }) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return gt`asked ${{ time: formatWeekdayTimestamp(createdAt, timestampFormat, now) }}, ${{
    ago: formatRelativeTimeLabel(createdAt, m, now),
  }}`;
}

const ContextParts = memo(function ContextParts({
  parts,
  cwd,
  threadRef,
}: {
  readonly parts: ReadonlyArray<OrchestrationV2QuestionContextPart>;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
}) {
  return parts.map((part, index) => {
    if (part.type === "markdown") {
      return (
        // oxlint-disable-next-line react/no-array-index-key -- parts have no id and only ever change together
        <ChatMarkdown key={index} text={part.markdown} cwd={cwd} threadRef={threadRef} />
      );
    }
    const page = readHtmlRenderReference(part);
    return page === undefined ? null : (
      <HtmlRenderFrame
        key={page.attachmentId}
        environmentId={threadRef.environmentId}
        htmlRender={page}
        threadRef={threadRef}
        copies="one"
      />
    );
  });
});

/** What the reader needs to decide: the card's context, and what only this question adds. */
export function QuestionContext({
  prompt,
  question,
  questionIndex,
  cwd,
  threadRef,
}: {
  readonly prompt: PendingUserInput;
  readonly question: Question;
  readonly questionIndex: number;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
}) {
  const card = <ContextParts key="card" parts={prompt.context ?? []} {...{ cwd, threadRef }} />;
  const own = <ContextParts key="own" parts={question.context ?? []} {...{ cwd, threadRef }} />;
  // The card's context was read with the first question, so a later one starts with its own.
  return (
    <div className="flex flex-col gap-3 text-foreground/85">
      {questionIndex === 0 ? [card, own] : [own, card]}
    </div>
  );
}

/** What the user asked in the chat while the card was open, newest last. */
export function QuestionReplies({
  prompt,
  cwd,
  threadRef,
}: {
  readonly prompt: PendingUserInput;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
}) {
  return prompt.replies?.map(({ runId, question, answer }) => (
    <div key={runId} className="flex flex-col gap-1 text-foreground/85">
      <p className="text-sm whitespace-pre-wrap wrap-anywhere">
        <T>
          <span className="font-semibold">You asked:</span> <Var>{question}</Var>
        </T>
      </p>
      <p className="text-sm font-semibold">
        <T>Answer:</T>
      </p>
      <ContextParts parts={answer} cwd={cwd} threadRef={threadRef} />
    </div>
  ));
}
