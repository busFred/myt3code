import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { markdownFieldsDirection, markdownProseDirection, textDirection } from "~/textDirection";
import { useGT } from "gt-react";
import {
  memo,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import { cn, isMacPlatform } from "~/lib/utils";
import { isEditableFocused } from "~/lib/editableFocus";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { isInSideChatPane } from "~/lib/sideChatPane";
import { CircleHelpIcon, Maximize2Icon } from "lucide-react";
import { BackgroundThreadContext } from "./backgroundThread";
import type { PendingUserInput } from "../../session-logic";
import { derivePendingUserInputProgress } from "../../pendingUserInput";
import { CheckboxMark } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Kbd } from "../ui/kbd";
import { ComposerBanner } from "./ComposerBanner";
import ChatMarkdown from "../ChatMarkdown";
import { answerBoxShortcutDigit } from "./answerBoxShortcutDigit";
import { QuestionCardDialog } from "./QuestionCardDialog";
import {
  hasQuestionContext,
  QuestionAskedAt,
  QuestionContext,
  QuestionReplies,
  QuestionContextScroll,
  CitableCardText,
  type CiteText,
} from "./QuestionCardContext";
import { DismissQuestionButton } from "./DismissQuestionButton";

interface PendingUserInputPanelProps {
  pendingUserInputs: PendingUserInput[];
  /** The question the composer answers; the others show as closed rows. */
  activeRequestId: RuntimeRequestId | null;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  disabled?: boolean;
  respondingRequestIds: RuntimeRequestId[];
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  /** False when the option could not be taken; the panel then does not select it. */
  onToggleOption: (questionId: string, optionValue: string) => boolean;
  onDismiss: (requestId: RuntimeRequestId) => void;
  /** Closes the active question, or opens another in its place. */
  onToggle: (requestId: RuntimeRequestId) => void;
  /** Puts a quote of the card into its answer; false when the answer takes none. */
  onCite: CiteText;
  /** A paste in the large view that no field took. */
  onPasteOutside: (clipboard: DataTransfer, trusted: boolean) => boolean;
  /** For the large view, which names all questions. */
  onShowQuestion: (questionIndex: number) => void;
  /** Where the large view, which covers the composer, wants to have it. */
  onAnswerSlot: (slot: HTMLElement | null) => void;
}

const NO_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};

export const ComposerPendingUserInputPanel = memo(function ComposerPendingUserInputPanel({
  pendingUserInputs,
  activeRequestId,
  cwd,
  threadRef,
  disabled = false,
  respondingRequestIds,
  answers,
  questionIndex,
  onToggleOption,
  onDismiss,
  onToggle,
  onCite,
  onPasteOutside,
  onShowQuestion,
  onAnswerSlot,
}: PendingUserInputPanelProps) {
  return pendingUserInputs.map((prompt) => {
    const active = prompt.requestId === activeRequestId;
    return (
      <ComposerPendingUserInputCard
        key={prompt.requestId}
        prompt={prompt}
        active={active}
        cwd={cwd}
        threadRef={threadRef}
        disabled={disabled}
        isResponding={respondingRequestIds.includes(prompt.requestId)}
        answers={active ? answers : NO_ANSWERS}
        questionIndex={active ? questionIndex : 0}
        onToggleOption={onToggleOption}
        onDismiss={onDismiss}
        onToggle={onToggle}
        onCite={onCite}
        onPasteOutside={onPasteOutside}
        onShowQuestion={onShowQuestion}
        onAnswerSlot={onAnswerSlot}
      />
    );
  });
});

const ComposerPendingUserInputCard = memo(function ComposerPendingUserInputCard({
  prompt,
  active,
  cwd,
  threadRef,
  disabled,
  isResponding,
  answers,
  questionIndex,
  onToggleOption,
  onDismiss,
  onToggle,
  onCite,
  onPasteOutside,
  onShowQuestion,
  onAnswerSlot,
}: {
  prompt: PendingUserInput;
  active: boolean;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  disabled: boolean;
  isResponding: boolean;
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionValue: string) => boolean;
  onDismiss: (requestId: RuntimeRequestId) => void;
  onToggle: (requestId: RuntimeRequestId) => void;
  onCite: CiteText;
  onPasteOutside: (clipboard: DataTransfer, trusted: boolean) => boolean;
  onShowQuestion: (questionIndex: number) => void;
  onAnswerSlot: (slot: HTMLElement | null) => void;
}) {
  const gt = useGT();
  // Message-mode requests remain answerable after their provider turn ends.
  const canRespond = prompt.responseCapability !== "not_resumable";
  const responseDisabled = disabled || isResponding || !canRespond;
  const optionsRef = useRef<HTMLDivElement>(null);
  const questionTextId = useId();
  const [optimisticSingleSelect, setOptimisticSingleSelect] = useState<{
    questionId: string;
    optionValue: string;
  } | null>(null);
  const [collapsedQuestionId, setCollapsedQuestionId] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const [cardPlaces] = useState(() => new Map<string, number>());
  const [largePlaces] = useState(() => new Map<string, number>());
  // Keep question identity stable for its shortcut listener.
  const progress = derivePendingUserInputProgress(prompt.questions, answers, questionIndex);
  const activeQuestion = progress.activeQuestion;
  const customAnswerActive = progress.customAnswer.trim().length > 0;
  // Read before later hooks to preserve the question's compiler cache.
  const draftSelectedOptions = activeQuestion?.options.map(
    (option) =>
      !customAnswerActive && progress.selectedOptionValues.includes(option.value ?? option.label),
  );
  // The agent waits for a blocking question, so closing it keeps the composer as its answer box.
  const togglesComposer = !active || prompt.responseMode === "message";
  const isCollapsed =
    !active || (collapsedQuestionId !== null && collapsedQuestionId === activeQuestion?.id);

  if (
    optimisticSingleSelect &&
    activeQuestion &&
    !activeQuestion.multiSelect &&
    (optimisticSingleSelect.questionId !== activeQuestion.id ||
      (!customAnswerActive &&
        progress.selectedOptionValues.includes(optimisticSingleSelect.optionValue)))
  ) {
    setOptimisticSingleSelect(null);
  }

  // The panel's own window: a thread pop-out has its own keys and focus.
  const ownerDocument = useOwnerWindow().document;

  const handleOptionSelection = (questionId: string, optionValue: string) => {
    if (disabled || isResponding) return;
    if (activeQuestion?.multiSelect) {
      onToggleOption(questionId, optionValue);
      return;
    }
    if (!onToggleOption(questionId, optionValue)) return;
    setOptimisticSingleSelect({ questionId, optionValue });
  };

  const selectOptionFromShortcut = useEffectEvent(handleOptionSelection);
  const backgroundThread = use(BackgroundThreadContext);
  const shortcutOptionCount =
    activeQuestion && !responseDisabled && !isCollapsed && !backgroundThread
      ? Math.min(activeQuestion.options.length, 9)
      : 0;
  const answerBoxFocused = useSyncExternalStore(
    (onChange) => subscribeToDocumentFocus(ownerDocument, onChange),
    () => isComposerEditorElement(ownerDocument.activeElement),
  );
  const shortcutBadgePrefix =
    shortcutOptionCount > 0 && answerBoxFocused
      ? isMacPlatform(navigator.platform)
        ? "⌥"
        : "Alt+"
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a document keydown listener for digit shortcuts while a question is answerable
  useEffect(() => {
    if (!activeQuestion || shortcutOptionCount === 0) return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (isInSideChatPane(target)) return;
      // Focus starts in the answer box, where a bare digit types, so a modifier selects there.
      let digit: number;
      if (isComposerEditorElement(target)) {
        digit = answerBoxShortcutDigit(event);
      } else {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (isEditableFocused(target)) return;
        if (
          target instanceof HTMLElement &&
          target.closest(
            '[role="dialog"], [aria-modal="true"], [role="menu"], [role="combobox"], [data-slot$="popup"]',
          )
        ) {
          return;
        }
        digit = Number.parseInt(event.key, 10);
      }
      if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
      const optionIndex = digit - 1;
      if (optionIndex >= activeQuestion.options.length) return;
      const option = activeQuestion.options[optionIndex];
      if (!option) return;
      event.preventDefault();
      if (event.repeat) return;
      selectOptionFromShortcut(activeQuestion.id, option.value ?? option.label);
    };
    ownerDocument.addEventListener("keydown", handler);
    return () => ownerDocument.removeEventListener("keydown", handler);
  }, [activeQuestion, shortcutOptionCount, ownerDocument]);

  if (!activeQuestion) {
    return null;
  }

  const promptDirection = markdownFieldsDirection(
    prompt.questions.flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
    ]),
  );
  const questionTextAlign = promptDirection === "rtl" ? "text-right" : "text-left";
  const showsContext = hasQuestionContext(prompt, activeQuestion);
  const options = {
    question: activeQuestion,
    selected: activeQuestion.options.map(
      (option, index) =>
        draftSelectedOptions?.[index] === true ||
        (optimisticSingleSelect?.questionId === activeQuestion.id &&
          optimisticSingleSelect.optionValue === (option.value ?? option.label)),
    ),
    align: questionTextAlign,
    disabled: disabled || isResponding,
    cwd,
    threadRef,
    onSelect: handleOptionSelection,
  };

  return (
    <Collapsible
      // What a low window has left beside its bars, the card's top row and the composer.
      className="[--card-room:calc(100dvh-20.5rem)]"
      dir={promptDirection}
      open={!isCollapsed}
      data-pending-user-input-options={shortcutOptionCount > 0 ? shortcutOptionCount : undefined}
      onOpenChange={(open) => {
        if (togglesComposer) onToggle(prompt.requestId);
        else setCollapsedQuestionId(open ? null : activeQuestion.id);
      }}
    >
      <CollapsibleTrigger
        render={<ComposerBanner.Row render={<button type="button" />} />}
        title={
          isCollapsed
            ? gt`Show the question and its options`
            : togglesComposer
              ? gt`Set the question aside to write a message`
              : gt`Hide the question and its options`
        }
        data-pending-user-input-toggle={isCollapsed ? "collapsed" : "expanded"}
        className="px-4 py-1.5 @max-[24rem]/composer-surface:px-2"
      >
        {showsContext ? (
          <ComposerBanner.Icon>
            <CircleHelpIcon className="text-primary" />
          </ComposerBanner.Icon>
        ) : null}
        <ComposerBanner.Content>
          <span
            className={cn(
              "min-w-0 text-muted-foreground",
              "truncate",
              isCollapsed && "max-w-1/2",
              showsContext && !isCollapsed && "font-semibold text-foreground",
            )}
            dir={textDirection(activeQuestion.header)}
          >
            {activeQuestion.header}
          </span>
          {isCollapsed ? (
            <>
              <ComposerBanner.Separator />
              <span
                className={cn("min-w-0 flex-1 truncate text-secondary-label", questionTextAlign)}
                dir={markdownProseDirection(activeQuestion.question)}
              >
                {activeQuestion.question}
              </span>
            </>
          ) : showsContext ? (
            <span className="min-w-0 shrink-0 text-muted-foreground @max-[26rem]:hidden">
              <QuestionAskedAt createdAt={prompt.createdAt} />
            </span>
          ) : null}
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="gap-0">
          {prompt.questions.length > 1 ? (
            <ComposerBanner.Count>
              {questionIndex + 1}/{prompt.questions.length}
            </ComposerBanner.Count>
          ) : null}
          {showsContext && !isCollapsed ? (
            <ComposerBanner.Dismiss
              render={<span role="button" tabIndex={0} />}
              aria-label={gt`Open the question large`}
              title={gt`Open the question large`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setLarge(true);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                event.stopPropagation();
                setLarge(true);
              }}
            >
              <Maximize2Icon className="size-3.5" />
            </ComposerBanner.Dismiss>
          ) : null}
          <ComposerBanner.ToggleIcon expanded={!isCollapsed} />
          {prompt.dismissible && !isCollapsed ? (
            <span className="ms-3 flex @max-[24rem]/composer-surface:ms-1">
              <DismissQuestionButton
                nested
                disabled={disabled || isResponding}
                onDismiss={() => onDismiss(prompt.requestId)}
              />
            </span>
          ) : null}
        </ComposerBanner.Actions>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {showsContext && !isCollapsed ? (
          <div className="mx-2 mb-2 overflow-hidden rounded-lg border border-border bg-background/60 @max-[24rem]/composer-surface:mx-0 @max-[24rem]/composer-surface:rounded-none @max-[24rem]/composer-surface:border-x-0 @max-[24rem]/composer-surface:bg-transparent">
            <QuestionContextScroll
              question={activeQuestion}
              places={cardPlaces}
              className="h-auto max-h-[min(15rem,24dvh,calc(var(--card-room)*0.4))]"
              scrollFade
            >
              <CitableCardText prompt={prompt} threadRef={threadRef} onCite={onCite}>
                <div className="flex flex-col gap-3 px-3 py-2.5">
                  <QuestionContext
                    prompt={prompt}
                    question={activeQuestion}
                    questionIndex={questionIndex}
                    cwd={cwd}
                    threadRef={threadRef}
                  />
                  <QuestionReplies prompt={prompt} cwd={cwd} threadRef={threadRef} />
                </div>
              </CitableCardText>
            </QuestionContextScroll>
          </div>
        ) : null}
        {/* A new question starts at the top, not at the previous question's scroll offset. */}
        <ComposerBanner.Scroll
          key={activeQuestion.id}
          className={
            showsContext ? "max-h-[min(20rem,34dvh,calc(var(--card-room)*0.6))]" : undefined
          }
        >
          <ComposerBanner.Body className="ps-6 pe-4 pb-1 wrap-break-word sm:ps-5.5 @max-[24rem]/composer-surface:px-3 @max-[16rem]/composer-surface:px-2">
            <div id={questionTextId}>
              <ChatMarkdown
                text={activeQuestion.question}
                cwd={cwd}
                threadRef={threadRef}
                lineBreaks
                className={cn(
                  "pt-0.5 text-foreground/85",
                  showsContext && "font-medium",
                  questionTextAlign,
                )}
              />
            </div>
            {/* Rows span the header row's width so the radios align with the question text and the shortcut column sits under the arrow. */}
            <div
              ref={optionsRef}
              role="group"
              aria-labelledby={questionTextId}
              className="-ms-2 mt-1.5 sm:-ms-1.5"
            >
              <QuestionOptions {...options} shortcutPrefix={shortcutBadgePrefix} />
            </div>
          </ComposerBanner.Body>
        </ComposerBanner.Scroll>
      </CollapsiblePanel>
      {large && !isCollapsed ? (
        <QuestionCardDialog
          prompt={prompt}
          question={activeQuestion}
          questionIndex={questionIndex}
          isAnswered={(index) =>
            derivePendingUserInputProgress(prompt.questions, answers, index).resolvedAnswer !== null
          }
          onCite={onCite}
          onPasteOutside={onPasteOutside}
          onShowQuestion={onShowQuestion}
          places={largePlaces}
          cwd={cwd}
          threadRef={threadRef}
          disabled={options.disabled}
          align={questionTextAlign}
          dir={promptDirection}
          options={<QuestionOptions {...options} shortcutPrefix={shortcutBadgePrefix} />}
          onSelect={handleOptionSelection}
          onAnswerSlot={onAnswerSlot}
          onDismiss={prompt.dismissible ? () => onDismiss(prompt.requestId) : undefined}
          onClose={() => setLarge(false)}
        />
      ) : null}
    </Collapsible>
  );
});

/** The answers to pick from, the same on the card and in its large view. */
function QuestionOptions({
  question,
  selected,
  align,
  disabled,
  shortcutPrefix,
  cwd,
  threadRef,
  onSelect,
}: {
  question: PendingUserInput["questions"][number];
  selected: ReadonlyArray<boolean>;
  align: string;
  disabled: boolean;
  shortcutPrefix: string;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  onSelect: (questionId: string, optionValue: string) => void;
}) {
  return question.options.map((option, index) => {
    const optionValue = option.value ?? option.label;
    const isSelected = selected[index] === true;
    // The preview sits outside the button: it can hold links.
    return (
      <div key={`${question.id}:${optionValue}`}>
        <button
          type="button"
          aria-pressed={isSelected}
          disabled={disabled}
          onClick={() => {
            onSelect(question.id, optionValue);
          }}
          className={cn(
            align,
            "group flex w-full items-start gap-2.5 rounded-md bg-transparent py-1.5 ps-2 sm:ps-1.5 outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/25",
            isSelected ? "text-foreground" : "text-foreground/70 hover:bg-muted/30",
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
          )}
        >
          {/* The h-5 slots match the label's line box, so the indicator and shortcut stay on its first line. */}
          <span className="pointer-events-none flex h-5 shrink-0 items-center">
            {question.multiSelect ? (
              <CheckboxMark checked={isSelected} variant="contrast" />
            ) : (
              <OptionRadio checked={isSelected} />
            )}
          </span>
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <span className="text-sm font-medium" dir={textDirection(option.label)}>
              {option.label}
            </span>
            {option.description && option.description !== option.label ? (
              <span
                className="text-secondary-label text-2xs"
                dir={textDirection(option.description)}
              >
                {option.description}
              </span>
            ) : null}
          </div>
          {index < 9 ? (
            <span className="flex h-5 min-w-7 shrink-0 items-center justify-end sm:min-w-6 @max-[16rem]/composer-surface:hidden">
              <Kbd>{`${shortcutPrefix}${index + 1}`}</Kbd>
            </span>
          ) : null}
        </button>
        {option.preview ? (
          <ChatMarkdown
            text={option.preview}
            cwd={cwd}
            threadRef={threadRef}
            lineBreaks
            className="ps-9 pe-2 pb-1.5 text-xs text-foreground/70 sm:ps-8"
          />
        ) : null}
      </div>
    );
  });
}

// Drawn with ui/radio-group's look instead of using its Radio: Radio only checks inside a
// RadioGroup, whose arrow keys would select options while the user moves focus.
function OptionRadio({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background not-dark:bg-clip-padding sm:size-4 dark:bg-input/32",
        checked ? "shadow-none" : "shadow-xs/5",
      )}
    >
      {checked ? (
        <span className="-inset-px absolute flex items-center justify-center rounded-circle bg-primary before:size-2 before:rounded-circle before:bg-primary-foreground sm:before:size-1.5 forced-colors:bg-[Highlight]" />
      ) : null}
    </span>
  );
}

function isComposerEditorElement(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !isInSideChatPane(target) &&
    target.closest('[data-testid="composer-editor"]') !== null
  );
}

function subscribeToDocumentFocus(doc: Document, onChange: () => void) {
  doc.addEventListener("focusin", onChange);
  doc.addEventListener("focusout", onChange);
  return () => {
    doc.removeEventListener("focusin", onChange);
    doc.removeEventListener("focusout", onChange);
  };
}
