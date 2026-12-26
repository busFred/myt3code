import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react";
import { CircleHelpIcon, Minimize2Icon, CheckIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { cn } from "~/lib/utils";
import type { PendingUserInput } from "~/session-logic";
import { useQuietThreadShellSelector } from "~/state/entities";
import { textDirection } from "~/textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  QuestionAskedAt,
  QuestionContext,
  QuestionReplies,
  QuestionContextScroll,
  CitableCardText,
  type CiteText,
} from "./QuestionCardContext";
import { DismissQuestionButton } from "./DismissQuestionButton";

/** A question card with room for big tables and drawings. It has no state of its own to answer with. */
export function QuestionCardDialog({
  prompt,
  question,
  questionIndex,
  isAnswered,
  onCite,
  onPasteOutside,
  onShowQuestion,
  places,
  cwd,
  threadRef,
  disabled,
  align,
  dir,
  options,
  onSelect,
  onAnswerSlot,
  onDismiss,
  onClose,
}: {
  readonly prompt: PendingUserInput;
  readonly question: PendingUserInput["questions"][number];
  readonly questionIndex: number;
  readonly isAnswered: (questionIndex: number) => boolean;
  readonly onCite: CiteText;
  readonly onPasteOutside: (clipboard: DataTransfer, trusted: boolean) => boolean;
  readonly onShowQuestion: (questionIndex: number) => void;
  readonly places: Map<string, number>;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly disabled: boolean;
  readonly align: string;
  readonly dir: "ltr" | "rtl" | "auto" | undefined;
  readonly options: ReactNode;
  readonly onSelect: (questionId: string, optionValue: string) => void;
  /** Gets the element the composer's message box moves into while this is open. */
  readonly onAnswerSlot: (slot: HTMLElement | null) => void;
  readonly onDismiss: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const popup = useRef<HTMLDivElement>(null);
  const askedBy = useQuietThreadShellSelector(threadRef, (shell) => shell?.title ?? null);

  const pickByDigit = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.repeat || disabled) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const digit = Number.parseInt(event.key, 10);
    const option = Number.isNaN(digit) ? undefined : question.options[digit - 1];
    if (option === undefined) return;
    event.preventDefault();
    onSelect(question.id, option.value ?? option.label);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        ref={popup}
        showCloseButton={false}
        initialFocus={popup}
        // Wide and high enough to reach under the window's own buttons, so it starts below them.
        className="h-[min(48rem,calc(100%-var(--below-title-bar,0px)))] max-w-6xl sm:mt-(--below-title-bar) sm:[--below-title-bar:max(0px,calc(var(--native-titlebar-height,0px)-0.5rem))]"
        dir={dir}
        onKeyDown={pickByDigit}
        // The message box takes its own pastes, which do not come by here: React sees it in the
        // composer. A picture or text pasted anywhere else in this window goes there too.
        onPaste={(event) => {
          if (event.defaultPrevented || !onPasteOutside(event.clipboardData, event.isTrusted))
            return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border py-1.5 ps-4 pe-2">
          <CircleHelpIcon aria-hidden className="size-4 shrink-0 text-primary" />
          {prompt.questions.length > 1 ? (
            <div className="-my-1.5 flex min-w-0 shrink self-stretch overflow-x-auto">
              {prompt.questions.map((entry, index) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-current={index === questionIndex ? "step" : undefined}
                  className={cn(
                    "flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    index === questionIndex
                      ? "border-primary font-semibold text-foreground"
                      : "border-transparent forced-colors:border-b-0 forced-colors:pb-0.5 text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => onShowQuestion(index)}
                >
                  {isAnswered(index) ? (
                    <CheckIcon aria-label={gt`Answered`} className="size-3.5 text-success" />
                  ) : null}
                  <span dir={textDirection(entry.header)}>{entry.header}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div
            className={cn(
              "flex min-w-0 flex-1 items-baseline gap-2",
              prompt.questions.length > 1 && "justify-end",
            )}
          >
            <DialogTitle className={cn("min-w-0", prompt.questions.length > 1 && "sr-only")}>
              <span className="block truncate text-sm" dir={textDirection(question.header)}>
                {question.header}
              </span>
            </DialogTitle>
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              <QuestionAskedAt createdAt={prompt.createdAt} />
              {askedBy === null ? null : (
                <>
                  {" "}
                  <T>
                    by “<Var>{askedBy}</Var>”
                  </T>
                </>
              )}
            </span>
          </div>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Back to the card`}
                onClick={onClose}
              />
            }
            label={gt`Back to the card`}
            side="bottom"
          >
            <Minimize2Icon />
          </SharedTooltipTrigger>
          {onDismiss === undefined ? null : (
            <span className="ms-2 flex">
              <DismissQuestionButton disabled={disabled} onDismiss={onDismiss} />
            </span>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <QuestionContextScroll
            question={question}
            places={places}
            radius="none"
            className="min-h-0 flex-1"
          >
            <div className="px-5 py-4">
              <CitableCardText prompt={prompt} threadRef={threadRef} onCite={onCite}>
                <QuestionContext
                  prompt={prompt}
                  question={question}
                  questionIndex={questionIndex}
                  cwd={cwd}
                  threadRef={threadRef}
                />
              </CitableCardText>
            </div>
          </QuestionContextScroll>
          {/* Its submit goes on to the composer's form, which this is a portal of. */}
          <form className="flex min-h-0 flex-col border-border bg-muted/40 max-md:max-h-3/5 max-md:border-t md:w-104 md:border-s">
            <ScrollArea key={question.id} radius="none" className="min-h-0 flex-1" observeContent>
              <div className="flex flex-col gap-2 px-4 py-4">
                <ChatMarkdown
                  text={question.question}
                  cwd={cwd}
                  threadRef={threadRef}
                  lineBreaks
                  className={cn("font-medium", align)}
                />
                <div role="group" aria-label={question.question} className="-ms-1.5">
                  {options}
                </div>
                {prompt.replies?.length ? (
                  <div className="flex flex-col gap-3 border-t border-border pt-3">
                    <CitableCardText prompt={prompt} threadRef={threadRef} onCite={onCite}>
                      <QuestionReplies prompt={prompt} cwd={cwd} threadRef={threadRef} />
                    </CitableCardText>
                  </div>
                ) : null}
              </div>
            </ScrollArea>
            {/* The message box itself, so an answer can hold whatever a message can. */}
            <div
              ref={onAnswerSlot}
              className="@container/composer-surface shrink-0 border-t border-border p-3 *:rounded-2xl *:border *:border-input *:bg-background"
            />
          </form>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
