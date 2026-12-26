import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react";
import { CircleHelpIcon, Minimize2Icon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn, isMacPlatform } from "~/lib/utils";
import type { PendingUserInput } from "~/session-logic";
import { useQuietThreadShellSelector } from "~/state/entities";
import { textDirection } from "~/textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { answerBoxShortcutDigit } from "./answerBoxShortcutDigit";
import { QuestionAskedAt, QuestionContext, QuestionReplies } from "./QuestionCardContext";

/** A question card with room for big tables and drawings. It has no state of its own to answer with. */
export function QuestionCardDialog({
  prompt,
  question,
  questionIndex,
  customAnswer,
  cwd,
  threadRef,
  disabled,
  align,
  dir,
  renderOptions,
  actions,
  onSelect,
  onAnswerText,
  onSubmit,
  onDismiss,
  onClose,
}: {
  readonly prompt: PendingUserInput;
  readonly question: PendingUserInput["questions"][number];
  readonly questionIndex: number;
  readonly customAnswer: string;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly disabled: boolean;
  readonly align: string;
  readonly dir: "ltr" | "rtl" | "auto" | undefined;
  readonly renderOptions: (shortcutPrefix: string) => ReactNode;
  readonly actions: ReactNode;
  readonly onSelect: (questionId: string, optionValue: string) => void;
  readonly onAnswerText: (questionId: string, text: string) => void;
  readonly onSubmit: () => void;
  readonly onDismiss: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const popup = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState(false);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const askedBy = useQuietThreadShellSelector(threadRef, (shell) => shell?.title ?? null);

  const pickByDigit = (event: KeyboardEvent<HTMLElement>) => {
    const { target, nativeEvent } = event;
    if (event.defaultPrevented || event.repeat || disabled) return;
    const inAnswerBox = isElementOfAnyWindow(target) && target.closest("textarea") !== null;
    const digit = inAnswerBox
      ? answerBoxShortcutDigit(nativeEvent)
      : event.metaKey || event.ctrlKey || event.altKey
        ? Number.NaN
        : Number.parseInt(event.key, 10);
    const option = Number.isNaN(digit) ? undefined : question.options[digit - 1];
    if (option === undefined) return;
    event.preventDefault();
    onSelect(question.id, option.value ?? option.label);
  };
  const sendByEnter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (sendShortcut !== "enter" && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    onSubmit();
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
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border py-1.5 ps-4 pe-2">
          <CircleHelpIcon aria-hidden className="size-4 shrink-0 text-primary" />
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <DialogTitle className="min-w-0">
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
          {prompt.questions.length > 1 ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {questionIndex + 1}/{prompt.questions.length}
            </span>
          ) : null}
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
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss question without answering`}
                  disabled={disabled}
                  onClick={onDismiss}
                />
              }
              label={gt`Dismiss question without answering`}
              side="bottom"
            >
              <XIcon />
            </SharedTooltipTrigger>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <ScrollArea
            key={question.context === undefined ? "card" : question.id}
            radius="none"
            className="min-h-0 flex-1"
            observeContent
          >
            <div className="px-5 py-4">
              <QuestionContext
                prompt={prompt}
                question={question}
                questionIndex={questionIndex}
                cwd={cwd}
                threadRef={threadRef}
              />
            </div>
          </ScrollArea>
          <form
            className="flex min-h-0 flex-col border-border bg-muted/40 max-md:max-h-1/2 max-md:border-t md:w-88 md:border-s"
            onSubmit={(event) => {
              event.preventDefault();
              // React hands a portal's events on to the composer's form around the card.
              event.stopPropagation();
              onSubmit();
            }}
          >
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
                  {renderOptions(typing ? (isMacPlatform(navigator.platform) ? "⌥" : "Alt+") : "")}
                </div>
                {prompt.replies?.length ? (
                  <div className="flex flex-col gap-3 border-t border-border pt-3">
                    <QuestionReplies prompt={prompt} cwd={cwd} threadRef={threadRef} />
                  </div>
                ) : null}
              </div>
            </ScrollArea>
            <div className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
              {question.allowCustomAnswer === false ? null : (
                <Textarea
                  size="sm"
                  rows={2}
                  aria-label={gt`Type your own answer`}
                  placeholder={gt`Type your own answer`}
                  value={customAnswer}
                  disabled={disabled}
                  onFocus={() => setTyping(true)}
                  onBlur={() => setTyping(false)}
                  onChange={(event) => onAnswerText(question.id, event.currentTarget.value)}
                  onKeyDown={sendByEnter}
                />
              )}
              {actions}
            </div>
          </form>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
