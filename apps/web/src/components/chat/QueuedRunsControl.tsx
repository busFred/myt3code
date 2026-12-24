import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveThreadQueueWorkflowState,
  queuedRunMoves,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  assistantCitationsToPlainText,
  collectAssistantCitations,
} from "@t3tools/shared/assistantCitations";
import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import type { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment as ContractChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { KeybindingShortcut } from "@t3tools/contracts/keybindings";
import { parseGoalCommand } from "@t3tools/contracts/orchestrationV2";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Clock3Icon,
  ImageIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { threadEnvironment } from "../../state/threads";
import { useQuietThreadProjection } from "../../state/entities";
import { useThreadTitle } from "../../state/threadTitles";
import { messageSenderReference, threadReferenceRef } from "@t3tools/client-runtime/thread-origin";
import { useAtomCommand } from "../../state/use-atom-command";
import { isImageAttachment, type ChatImageAttachment, type ChatMessage } from "../../types";
import { cn } from "~/lib/utils";
import { markdownProseDirection } from "~/textDirection";
import { trimMessageText } from "@t3tools/shared/model";
import { formatShortcutKeyParts, formatShortcutLabel } from "../../keybindings";
import { Button, InlineButton } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { toastManager } from "../ui/toast";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { AssistantCitationChip } from "./AssistantCitationChip";
import { ModelMentionChip } from "./ModelMentionChip";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { useScheduledTaskTitle } from "./TimelineUserMessageRow";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
}

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

export const QUEUED_LIST_OPEN_STORAGE_KEY = "t3code:queued-list-open:v1";

type ThreadQueueProjection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

function queuedImageResources(projection: ThreadQueueProjection | undefined) {
  if (!projection) return [];
  return deriveThreadQueueWorkflowState(projection).queuedRuns.flatMap(({ attachments }) =>
    attachments.flatMap((attachment) =>
      isImageAttachment(attachment)
        ? [{ _tag: "attachment" as const, attachmentId: attachment.id }]
        : [],
    ),
  );
}

function firstLine(text: string): string {
  return (
    assistantCitationsToPlainText(text)
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim()
      // Mentioned macOS paths can be NFD; compose them like the chips in the body.
      .normalize("NFC") ?? ""
  );
}

/**
 * The thread's queued messages, folded into one card above the composer. Without a composer
 * (a provider subagent's thread) the card stands detached at the end of the timeline.
 */
export function QueuedRunsControl({
  ref,
  placement = "composer",
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  readonly placement?: "composer" | "timeline";
  readonly canOperateThread: boolean;
  readonly steerShortcut?: KeybindingShortcut | null;
  readonly editShortcutLabel?: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  readonly isSavingEdit?: boolean;
  /** Set while something else holds the composer, such as an open question. */
  readonly workspaceMissing?: boolean;
  readonly editBlockedReason: string | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly onCancelEdit: () => void;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const steerShortcutLabel = props.steerShortcut ? formatShortcutLabel(props.steerShortcut) : null;
  const steerShortcutKeyParts = props.steerShortcut
    ? formatShortcutKeyParts(props.steerShortcut)
    : null;
  const projection = useQuietThreadProjection(
    scopeThreadRef(props.environmentId, props.threadId),
  )?.projection;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun);
  const [open, setOpen] = useLocalStorage(QUEUED_LIST_OPEN_STORAGE_KEY, false, Schema.Boolean);
  const queueListId = useId();
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const steerInFlightRef = useRef(false);
  // Run-only acknowledgements can resurrect pending rows after cancellation or startup.
  const acknowledgedMessageIds = new Set((projection?.messages ?? []).map((message) => message.id));
  const queuedImageAttachmentResources = queuedImageResources(projection);
  const queuedImageAttachmentUrls = useAssetUrls(
    props.environmentId,
    queuedImageAttachmentResources,
  );
  const workflow = projection ? deriveThreadQueueWorkflowState(projection, messages) : null;
  const queued = workflow?.queuedRuns ?? [];
  const activeRun = workflow?.activeRun ?? null;
  const canSendRun = (startsOwnTurn: boolean, stopBlocksPromotion = false) =>
    !props.workspaceMissing &&
    (workflow?.canSendNow === true ||
      (workflow?.canPromoteToSteer === true &&
        !stopBlocksPromotion &&
        (!startsOwnTurn || workflow.promoteSkipsCompaction === true)));
  const queuedImageUrlById = new Map(
    queuedImageAttachmentUrls.flatMap((url, index) => {
      const resource = queuedImageAttachmentResources[index];
      return url && resource ? [[resource.attachmentId, url] as const] : [];
    }),
  );
  const optimisticQueued = props.optimisticMessages.filter(
    (message) => message.inputIntent === "queued_turn" && !acknowledgedMessageIds.has(message.id),
  );
  const items = [
    ...queued.map(({ run, text, attachments, context, message }, serverIndex) => ({
      key: run.id,
      message,
      runId: run.id,
      messageId: run.userMessageId,
      startsOwnTurn: queued[serverIndex]!.startsOwnTurn,
      stopBlocksPromotion: queued[serverIndex]!.stopBlocksPromotion,
      serverIndex,
      text,
      // A guest's message keeps the guest's words; the owner can cancel it, not rewrite it.
      editable: context?.guest === undefined,
      attachments,
      fileCount: attachments.filter((attachment) => !isImageAttachment(attachment)).length,
      thumbnails: attachments.filter(isImageAttachment).map<ChatImageAttachment>((attachment) => {
        const previewUrl = queuedImageUrlById.get(attachment.id);
        return {
          ...attachment,
          type: "image",
          ...(previewUrl ? { previewUrl } : {}),
        };
      }),
      pending: false,
    })),
    ...optimisticQueued.map((message) => ({
      key: message.id,
      message: undefined,
      runId: null,
      messageId: null,
      startsOwnTurn: false,
      stopBlocksPromotion: false,
      serverIndex: null,
      text: message.text,
      editable: true,
      attachments: [] as ReadonlyArray<ContractChatAttachment>,
      fileCount: (message.attachments ?? []).filter((attachment) => !isImageAttachment(attachment))
        .length,
      thumbnails: (message.attachments ?? []).filter(isImageAttachment),
      pending: true,
    })),
  ];

  const sendQueuedMessage = async (queuedRunId: RunId) => {
    const startsOwnTurn = queued.some(
      (entry) => entry.run.id === queuedRunId && entry.startsOwnTurn,
    );
    if (!canSendRun(startsOwnTurn) || steerInFlightRef.current) return;
    steerInFlightRef.current = true;
    setBusyRunId(queuedRunId);
    const result = workflow?.canSendNow
      ? await resume({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, runId: queuedRunId },
        })
      : activeRun !== null
        ? await promote({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, queuedRunId, targetRunId: activeRun.id },
          })
        : null;
    steerInFlightRef.current = false;
    setBusyRunId(null);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: messages(msg("Could not send queued message")),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : messages(msg("An error occurred.")),
      });
    }
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (!next) return optimisticQueued.length > 0;
      // Keep the chord whenever a queued head exists, even if blocked or being edited,
      // so it cannot fall through to submit the composer draft or insert a line break.
      if (
        next.run.id === props.editingRunId ||
        !canSendRun(next.startsOwnTurn, next.stopBlocksPromotion)
      ) {
        return true;
      }
      if (!repeat && busyRunId === null) void sendQueuedMessage(next.run.id);
      return true;
    },
    // Leave the key to caret navigation while editing.
    editLatest(repeat) {
      const latest = queued.at(-1);
      if (
        !latest ||
        latest.context?.guest !== undefined ||
        props.editingRunId !== null ||
        props.isSavingEdit === true ||
        props.editBlockedReason !== null ||
        busyRunId !== null
      ) {
        return false;
      }
      if (!repeat) {
        setOpen(true);
        props.onEditQueuedRun({
          runId: latest.run.id,
          messageId: latest.run.userMessageId,
          text: latest.text,
          attachments: latest.attachments,
        });
      }
      return true;
    },
  }));

  if (items.length === 0) return null;

  const remove = async (runId: RunId) => {
    setBusyRunId(runId);
    await cancel({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId },
    });
    setBusyRunId(null);
  };

  const move = async (runId: RunId, beforeRunId: RunId | null) => {
    setBusyRunId(runId);
    const result = await reorder({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId, beforeRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title:
          errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
          messages(msg("An error occurred.")),
      });
    }
  };

  type QueueItem = (typeof items)[number];

  const previewTextOf = (item: QueueItem) =>
    isAttachmentOnlyBootstrapPrompt(item.text)
      ? ""
      : trimMessageText(
          composerFileLinksToPlainText(
            replaceComposerContextReferences(item.text, (reference) => reference.label),
          ),
        );

  const isEditingItem = (item: QueueItem) =>
    item.runId !== null && item.runId === props.editingRunId;

  const sendNowButton = (item: QueueItem) => {
    if (!canSendRun(item.startsOwnTurn, item.stopBlocksPromotion) || isEditingItem(item)) {
      return null;
    }
    // The server decides on the agent's text, and a goal command can stop the turn.
    const sentText = { text: item.message?.text ?? item.text, attachments: item.attachments };
    const movesCommandFirst = isSlashCommand(sentText) && parseGoalCommand(sentText) === null;
    return (
      <SharedTooltipTrigger
        render={<span className="relative z-10 flex shrink-0" />}
        label={
          item.serverIndex === 0 && steerShortcutLabel
            ? workflow?.canSendNow
              ? gt`Start a turn with this message (${{ shortcut: steerShortcutLabel }})`
              : workflow?.promoteSkipsCompaction
                ? gt`Skip compaction and send this message (${{ shortcut: steerShortcutLabel }})`
                : movesCommandFirst
                  ? gt`Move this command to the front of the queue (${{ shortcut: steerShortcutLabel }})`
                  : gt`Send into the current turn (${{ shortcut: steerShortcutLabel }})`
            : workflow?.canSendNow
              ? gt`Start a turn with this message`
              : workflow?.promoteSkipsCompaction
                ? gt`Skip compaction and send this message`
                : movesCommandFirst
                  ? gt`Move this command to the front of the queue`
                  : gt`Send into the current turn`
        }
      >
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={item.runId === null || busyRunId !== null}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (item.runId !== null) {
              void sendQueuedMessage(item.runId);
            }
          }}
        >
          <ArrowUpIcon />
          <T>Send now</T>
          {item.serverIndex === 0 && steerShortcutKeyParts ? (
            <span aria-hidden className="inline-flex pointer-coarse:hidden">
              <KbdGroup>
                {steerShortcutKeyParts.map((part, index) => (
                  <Kbd key={index === steerShortcutKeyParts.length - 1 ? "key" : part}>
                    {part === "Enter" ? "\u21b5" : part}
                  </Kbd>
                ))}
              </KbdGroup>
            </span>
          ) : null}
        </Button>
      </SharedTooltipTrigger>
    );
  };

  const rowActions = (item: QueueItem) => {
    if (isEditingItem(item)) {
      return (
        <>
          <span className="px-1 text-foreground">
            <T>Editing in the composer</T>
          </span>
          <Button
            size="xs"
            variant="ghost"
            aria-label={gt`Cancel editing queued message`}
            onClick={props.onCancelEdit}
          >
            <T>Cancel</T>
          </Button>
        </>
      );
    }
    return (
      <>
        {item.serverIndex === 0 ? sendNowButton(item) : null}
        {item.pending ? (
          <span className="flex items-center gap-1 px-1 text-muted-foreground">
            <Clock3Icon aria-hidden className="size-3" />
            <T>Saving</T>
          </span>
        ) : null}
        {/* Only the next message keeps Send now in view; the rest wait for pointer or focus.
            The VS Code-like layout gives them no width until then, so the text runs to the edge. */}
        <span className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/queued:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none in-data-[layout-mode=vscode]:hidden in-data-[layout-mode=vscode]:group-hover/queued:flex in-data-[layout-mode=vscode]:group-focus-within/queued:flex in-data-[layout-mode=vscode]:group-focus-within/queued:opacity-100 in-data-[layout-mode=vscode]:pointer-coarse:flex">
          {item.serverIndex === 0 ? null : sendNowButton(item)}
          {props.canOperateThread && item.serverIndex !== null && queued.length > 1
            ? queuedRunMoves(queued, item.serverIndex, messages).map(
                ({ id, title, beforeRunId }) => (
                  <SharedTooltipTrigger
                    key={id}
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={title}
                        disabled={busyRunId !== null || beforeRunId === undefined}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          if (item.runId === null || beforeRunId === undefined) return;
                          void move(item.runId, beforeRunId);
                        }}
                      />
                    }
                    label={title}
                  >
                    {id === "moveUp" ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  </SharedTooltipTrigger>
                ),
              )
            : null}
          {/* The span keeps the tooltip, and its reason, on a disabled button. */}
          <SharedTooltipTrigger
            render={<span className="flex shrink-0" />}
            label={
              props.editBlockedReason ??
              (item.serverIndex === queued.length - 1 && props.editShortcutLabel
                ? gt`Edit in the composer (${{ shortcut: props.editShortcutLabel }})`
                : gt`Edit in the composer`)
            }
          >
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Edit queued message`}
              disabled={
                item.runId === null ||
                !item.editable ||
                busyRunId !== null ||
                props.editBlockedReason !== null
              }
              onClick={() => {
                if (item.runId !== null && item.messageId !== null) {
                  props.onEditQueuedRun({
                    runId: item.runId,
                    messageId: item.messageId,
                    text: item.text,
                    attachments: item.attachments,
                  });
                }
              }}
            >
              <PencilIcon />
            </Button>
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Remove queued message`}
                disabled={item.runId === null || busyRunId !== null}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (item.runId !== null) void remove(item.runId);
                }}
              />
            }
            label={<T>Remove from queue</T>}
          >
            <XIcon />
          </SharedTooltipTrigger>
        </span>
      </>
    );
  };

  const countLabel = gt`${plural(
    { count: items.length },
    {
      one: part`${{ count: items.length }} queued`,
      other: part`${{ count: items.length }} queued`,
    },
  )}`;
  const next = items[0]!;
  const nextPreview = firstLine(previewTextOf(next));
  const laterAt = workflow?.laterAt ?? null;
  // Pure: a row's sender title needs a thread subscription, which the folded line avoids.
  const nextSender = next.message ? resolveUserMessagePresentation(next.message) : null;

  const card = (
    <ComposerBanner.Root
      role="region"
      aria-label={gt`${plural(
        { count: items.length },
        {
          one: part`${{ count: items.length }} queued message`,
          other: part`${{ count: items.length }} queued messages`,
        },
      )}`}
      data-thread-queue="true"
      data-chat-composer-collapsed-controls="true"
      detached={placement === "timeline"}
      className="flex min-h-0 flex-col after:shrink-0"
    >
      <ComposerBanner.Row className="relative rounded-xl hover:bg-foreground/5">
        <ComposerBanner.Icon>
          <Clock3Icon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? queueListId : undefined}
            className="flex-none cursor-pointer font-medium text-muted-foreground tabular-nums outline-none before:absolute before:inset-0 before:rounded-xl focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring"
            // Keep the composer focused; keyboard activation still works.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setOpen(!open)}
          >
            {countLabel}
          </button>
          {open && laterAt === null ? null : (
            <>
              <ComposerBanner.Separator />
              <span className="flex-none text-muted-foreground">
                {laterAt === null ? (
                  <T>Next:</T>
                ) : (
                  gt`Waiting until ${{
                    time: formatUpcomingTimestamp(
                      DateTime.formatIso(laterAt),
                      props.timestampFormat,
                      undefined,
                      undefined,
                      messages,
                    ),
                  }}`
                )}
              </span>
            </>
          )}
          {open ? null : (
            <>
              <QueuedSenderLabels presentation={nextSender} agentTitle={undefined} />
              <span
                className="min-w-0 truncate text-foreground"
                dir={markdownProseDirection(nextPreview)}
              >
                {nextPreview || (
                  <QueuedAttachmentCount
                    imageCount={next.thumbnails.length}
                    fileCount={next.fileCount}
                  />
                )}
              </span>
            </>
          )}
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="flex-nowrap">
          {open ? null : sendNowButton(next)}
          <ComposerBanner.ToggleIcon expanded={open} />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      {open ? (
        <ComposerBanner.Scroll className="max-h-[min(18rem,40dvh)]">
          <ComposerBanner.Children render={<ol id={queueListId} />}>
            {items.map((item, position) => (
              <QueuedRow
                key={item.key}
                environmentId={props.environmentId}
                message={item.message}
                position={position + 1}
                total={items.length}
                previewText={previewTextOf(item)}
                thumbnails={item.thumbnails}
                fileCount={item.fileCount}
                isEditing={isEditingItem(item)}
                timestampFormat={props.timestampFormat}
                onOpenThread={props.onOpenThread}
                onImageExpand={props.onImageExpand}
              >
                {rowActions(item)}
              </QueuedRow>
            ))}
          </ComposerBanner.Children>
        </ComposerBanner.Scroll>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {countLabel}
      </span>
    </ComposerBanner.Root>
  );

  return placement === "timeline" ? (
    <div className="chat-content-lane pb-4">{card}</div>
  ) : (
    <ComposerBanner.Attachment>{card}</ComposerBanner.Attachment>
  );
}

function QueuedAttachmentCount({
  imageCount,
  fileCount,
}: {
  readonly imageCount: number;
  readonly fileCount: number;
}) {
  const gt = useGT();
  const count = imageCount + fileCount;
  if (count === 0) return null;
  return (
    <span className="text-muted-foreground">
      {fileCount === 0
        ? gt`${plural({ count }, { one: part`${{ count }} image`, other: part`${{ count }} images` })}`
        : imageCount === 0
          ? gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`
          : gt`${plural(
              { count },
              { one: part`${{ count }} attachment`, other: part`${{ count }} attachments` },
            )}`}
    </span>
  );
}

type QueuedRunMessage = NonNullable<ThreadQueueProjection["messages"][number]>;

function QueuedMessageText(props: {
  readonly text: string;
  readonly environmentId: EnvironmentId;
}) {
  const { text } = props;
  const chips: Array<{ start: number; end: number; node: ReactNode }> = [];
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    chips.push({ start, end, node: <AssistantCitationChip key={start} citation={citation} /> });
  }
  for (const mention of collectComposerModelMentions(text)) {
    chips.push({
      start: mention.start,
      end: mention.end,
      node: (
        <ModelMentionChip
          key={mention.start}
          environmentId={props.environmentId}
          instanceId={mention.instanceId}
          model={mention.model}
          source={mention.source}
        />
      ),
    });
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const chip of chips.toSorted((left, right) => left.start - right.start)) {
    if (chip.start < cursor) continue;
    parts.push(text.slice(cursor, chip.start), chip.node);
    cursor = chip.end;
  }
  parts.push(text.slice(cursor));
  const prose = parts.filter((part) => typeof part === "string").join(" ");
  return (
    <p className="whitespace-pre-wrap wrap-anywhere" dir={markdownProseDirection(prose)}>
      {parts}
    </p>
  );
}

/** Who sent a queued message, when it was not the user. */
function QueuedSenderLabels({
  presentation,
  agentTitle,
}: {
  readonly presentation: ReturnType<typeof resolveUserMessagePresentation> | null;
  /** The sending thread's title, when the caller has it. */
  readonly agentTitle: string | undefined;
}) {
  const gt = useGT();
  const attribution = presentation?.attribution ?? null;
  const sender =
    attribution === "automation"
      ? { label: gt`Automation`, fit: true }
      : attribution === "agent"
        ? {
            label:
              agentTitle ||
              gt({ context: "fallback name of the agent that sent a message" })`Agent`,
            fit: !agentTitle,
          }
        : attribution === "t3code"
          ? { label: <T>Sent by T3 Code</T>, fit: true }
          : null;
  return (
    <>
      {sender ? (
        <span
          className={cn(
            "flex-none rounded-full border border-border px-1.5 text-2xs/4 text-muted-foreground",
            !sender.fit && "max-w-1/3 truncate",
          )}
        >
          {sender.label}
        </span>
      ) : null}
      {presentation?.guestName === undefined ? null : (
        <span className="max-w-1/3 flex-none truncate rounded-full border border-guest/50 px-1.5 text-2xs/4 text-guest-foreground">
          {presentation.guestName}
          <span className="sr-only">
            {" "}
            {gt({ context: "marks the sender of a message as a guest" })`(guest)`}
          </span>
        </span>
      )}
    </>
  );
}

/** One queued message: a line that opens in place to its full text, images and sender. */
function QueuedRow(props: {
  readonly environmentId: EnvironmentId;
  readonly message: QueuedRunMessage | undefined;
  readonly position: number;
  readonly total: number;
  readonly previewText: string;
  readonly thumbnails: ReadonlyArray<ChatImageAttachment>;
  readonly fileCount: number;
  readonly isEditing: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const presentation = props.message ? resolveUserMessagePresentation(props.message) : null;
  const attribution = presentation?.attribution ?? null;
  const scheduledTaskId = presentation?.scheduledTaskId;
  const sender =
    attribution === "agent" && props.message ? messageSenderReference(props.message) : null;
  const senderRef = sender === null ? null : threadReferenceRef(sender, props.environmentId);
  const taskTitle = useScheduledTaskTitle(props.environmentId, scheduledTaskId);
  const senderTitle = useThreadTitle(senderRef, props.environmentId) || sender?.title?.trim();
  const linkedSenderEnvironment = useEnvironment(
    props.message?.linkedSender?.environmentId ?? null,
  );
  const line =
    attribution === "automation"
      ? (taskTitle ?? firstLine(props.previewText))
      : firstLine(props.previewText);
  const canOpenSenderThread =
    attribution === "agent" &&
    senderRef !== null &&
    // Only an environment this client is connected to can open the sender's thread there.
    (props.message?.linkedSender === undefined || linkedSenderEnvironment !== null);

  return (
    <li
      aria-label={gt`Queued message ${{ position: props.position }} of ${{ total: props.total }}, not sent`}
      aria-posinset={props.position}
      aria-setsize={props.total}
      aria-current={props.isEditing ? "true" : undefined}
      className="group/queued"
    >
      <ComposerBanner.Row
        className={cn(
          "relative rounded-lg hover:bg-foreground/5",
          props.isEditing && "ring-1 ring-primary/60 ring-inset",
        )}
      >
        <ComposerBanner.Icon className="text-muted-foreground tabular-nums">
          {props.position}
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <QueuedSenderLabels presentation={presentation} agentTitle={senderTitle} />
          {props.thumbnails.length > 0 && line ? (
            <ImageIcon aria-hidden className="size-3 flex-none text-muted-foreground" />
          ) : null}
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? bodyId : undefined}
            dir={markdownProseDirection(line)}
            className={cn(
              "min-w-0 flex-1 cursor-pointer truncate text-start outline-none before:absolute before:inset-0 before:rounded-lg focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring",
              props.isEditing || expanded ? "text-muted-foreground" : "text-foreground",
            )}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setExpanded((value) => !value)}
          >
            {line || (
              <QueuedAttachmentCount
                imageCount={props.thumbnails.length}
                fileCount={props.fileCount}
              />
            )}
          </button>
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="relative z-10 flex-nowrap">
          {props.children}
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      {expanded ? (
        <ComposerBanner.Body
          id={bodyId}
          className="flex max-h-60 flex-col gap-2 overflow-auto pe-2 pt-1 pb-2 text-foreground"
        >
          {props.thumbnails.length > 0 ? (
            <span className="flex flex-wrap items-center gap-1">
              {props.thumbnails.map((thumbnail) => (
                <button
                  key={thumbnail.id}
                  type="button"
                  aria-label={gt`Preview ${{ name: thumbnail.name }}`}
                  disabled={!thumbnail.previewUrl}
                  className="size-8 overflow-hidden rounded-md border border-border/70 bg-background enabled:cursor-zoom-in"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const preview = buildExpandedImagePreview(props.thumbnails, thumbnail.id);
                    if (preview) props.onImageExpand(preview);
                  }}
                >
                  {thumbnail.previewUrl ? (
                    <img
                      src={thumbnail.previewUrl}
                      alt={thumbnail.name}
                      className="size-full object-cover"
                    />
                  ) : (
                    <span aria-label={thumbnail.name} className="block size-full bg-muted/60" />
                  )}
                </button>
              ))}
            </span>
          ) : null}
          {props.previewText ? (
            <QueuedMessageText text={props.previewText} environmentId={props.environmentId} />
          ) : null}
          {props.message ? (
            <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
              {canOpenSenderThread ? (
                <InlineButton
                  tone="muted"
                  onClick={() => props.onOpenThread(senderRef.threadId, senderRef.environmentId)}
                >
                  <T>Open thread</T>
                </InlineButton>
              ) : null}
              {scheduledTaskId ? (
                <InlineButton
                  tone="muted"
                  render={
                    <Link
                      to="/settings/scheduled-tasks"
                      search={{ environmentId: props.environmentId, taskId: scheduledTaskId }}
                    />
                  }
                >
                  <T>Open automation</T>
                </InlineButton>
              ) : null}
              <TimelineRowTimestamp
                createdAt={DateTime.formatIso(props.message.createdAt)}
                timestampFormat={props.timestampFormat}
                alwaysVisible
              />
            </span>
          ) : null}
        </ComposerBanner.Body>
      ) : null}
    </li>
  );
}
