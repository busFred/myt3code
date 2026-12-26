import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { OrchestrationV2QuestionContextPart } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readHtmlRenderReference } from "@t3tools/shared/htmlRender";
import { T, useGT, useMessages, Var } from "gt-react";
import { memo, type ComponentProps, type ReactNode, useState } from "react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import type { PendingUserInput } from "~/session-logic";
import { formatWeekdayTimestamp } from "~/timestampFormat";
import { ChevronRightIcon } from "lucide-react";
import { observeResize } from "~/lib/observeResize";
import ChatMarkdown from "../ChatMarkdown";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ScrollArea } from "../ui/scroll-area";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";

type Question = PendingUserInput["questions"][number];
export type CiteText = NonNullable<ComponentProps<typeof AssistantSelectionToolbar>["onCite"]>;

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
      />
    );
  });
});

/**
 * What the reader needs to decide. The part for all questions was read with the first one, so a
 * later one with a part of its own shows that, and the shared part folded under it.
 */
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
  const shared = prompt.context?.length ? (
    <ContextParts parts={prompt.context} {...{ cwd, threadRef }} />
  ) : null;
  const own = question.context?.length ? (
    <ContextParts parts={question.context} {...{ cwd, threadRef }} />
  ) : null;
  const folds = questionIndex > 0 && own !== null && shared !== null;
  return (
    <div className="flex flex-col gap-3 text-foreground/85">
      {folds ? null : shared}
      {own}
      {folds ? (
        <div className="border-t border-border pt-2">
          <Collapsible>
            <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1.5 rounded-md text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 transition-transform group-data-panel-open:rotate-90"
              />
              <T>What all questions are about</T>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div className="flex flex-col gap-3 pt-2">{shared}</div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      ) : null}
    </div>
  );
}

/** Text on a card can be cited into its answer, with the same right-click menu as in the chat. */
export function CitableCardText({
  prompt,
  threadRef,
  onCite,
  children,
}: {
  readonly prompt: PendingUserInput;
  readonly threadRef: ScopedThreadRef;
  readonly onCite: CiteText;
  readonly children: ReactNode;
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  return (
    <div ref={setViewport} data-assistant-citation-viewport="true" className="select-text">
      <AssistantSelectionToolbar
        viewport={viewport}
        isWorking={false}
        threadRef={threadRef}
        onCite={onCite}
        floating={false}
      />
      <div
        tabIndex={-1}
        className="outline-none"
        data-assistant-citation-source={prompt.requestId}
        data-assistant-citation-environment={threadRef.environmentId}
        data-assistant-citation-thread={threadRef.threadId}
      >
        {children}
      </div>
    </div>
  );
}

/** Scrolls one question's page, and brings it back to where the reader left it. */
export function QuestionContextScroll({
  question,
  places,
  ...props
}: ComponentProps<typeof ScrollArea> & {
  readonly question: Question;
  /** Where each page was left; the caller keeps it while the card is open. */
  readonly places: Map<string, number>;
}) {
  // Questions without a part of their own share one page, so it stays where it is.
  const page = question.context?.length ? question.id : "card";
  return (
    <ScrollArea
      key={page}
      ref={(root) => {
        const viewport = root?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
        const content = viewport?.firstElementChild;
        if (!viewport || !content) return;
        const left = places.get(page) ?? 0;
        // Pictures and pages get their height late, and until then the place may not exist.
        let returning = left > 0;
        const comeBack = () => {
          if (!returning) return;
          viewport.scrollTop = left;
          if (Math.abs(viewport.scrollTop - left) <= 1) returning = false;
        };
        const stop = () => {
          returning = false;
        };
        const remember = () => {
          if (!returning) places.set(page, viewport.scrollTop);
        };
        comeBack();
        const stopObserving = observeResize(content, comeBack);
        viewport.addEventListener("scroll", remember);
        viewport.addEventListener("wheel", stop, { passive: true });
        viewport.addEventListener("pointerdown", stop);
        viewport.addEventListener("keydown", stop);
        return () => {
          stopObserving();
          viewport.removeEventListener("scroll", remember);
          viewport.removeEventListener("wheel", stop);
          viewport.removeEventListener("pointerdown", stop);
          viewport.removeEventListener("keydown", stop);
        };
      }}
      observeContent
      {...props}
    />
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
