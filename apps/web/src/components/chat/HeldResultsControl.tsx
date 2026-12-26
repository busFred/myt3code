import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { deriveHeldSubagentResults } from "@t3tools/client-runtime/state/thread-workflows";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { Clock3Icon, SendHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";

/** Says that an idle thread holds subagent results, until when, and starts them now on request. */
export function HeldResultsControl(props: {
  readonly placement: "composer" | "timeline";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canSendNow: boolean;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const messages = useMessages();
  const projection = useQuietThreadProjection(
    scopeThreadRef(props.environmentId, props.threadId),
  )?.projection;
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const [busy, setBusy] = useState(false);
  const held = projection ? deriveHeldSubagentResults(projection) : null;
  if (held === null) return null;

  const sendNow = async () => {
    setBusy(true);
    const result = await resume({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId: held.runId },
    });
    setBusy(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: messages(msg("Could not send the results")),
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : messages(msg("An error occurred.")),
    });
  };

  const waiting = gt`${plural(
    { count: held.results },
    {
      one: part`${{ count: held.results }} result waiting`,
      other: part`${{ count: held.results }} results waiting`,
    },
  )}`;
  const working = gt`${plural(
    { count: held.working },
    {
      one: part`${{ count: held.working }} subagent still running`,
      other: part`${{ count: held.working }} subagents still running`,
    },
  )}`;
  const label = held.working === 0 ? waiting : `${waiting}, ${working}`;
  const card = (
    <ComposerBanner.Root
      role="region"
      aria-label={label}
      data-held-results="true"
      detached={props.placement === "timeline"}
      className="flex min-h-0 flex-col after:shrink-0"
    >
      <ComposerBanner.Row className="relative rounded-xl">
        <ComposerBanner.Icon>
          <Clock3Icon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <span className="min-w-0 truncate font-medium text-muted-foreground tabular-nums">
            {label}
          </span>
          <ComposerBanner.Separator />
          <span className="flex-none text-muted-foreground">
            {gt`Waiting until ${{
              time: formatUpcomingTimestamp(
                DateTime.formatIso(held.until),
                props.timestampFormat,
                undefined,
                undefined,
                messages,
              ),
            }}`}
          </span>
        </ComposerBanner.Content>
        {props.canSendNow ? (
          <ComposerBanner.Actions className="flex-nowrap">
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Send now`}
                  disabled={busy}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => void sendNow()}
                />
              }
              label={gt`Start a turn with these results`}
            >
              <SendHorizontalIcon />
            </SharedTooltipTrigger>
          </ComposerBanner.Actions>
        ) : null}
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
  return props.placement === "timeline" ? (
    <div className="chat-content-lane pb-4">{card}</div>
  ) : (
    <ComposerBanner.Attachment>{card}</ComposerBanner.Attachment>
  );
}
