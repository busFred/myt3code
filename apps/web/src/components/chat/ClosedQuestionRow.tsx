import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { useState } from "react";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { usePendingUserInputAnswers } from "../../questionAnswers";

type QuestionItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;

/** A question that closed without an answer, and the way back to it. */
export function ClosedQuestionRow({
  environmentId,
  item,
  onReopen,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: QuestionItem;
  readonly onReopen: ((requestId: QuestionItem["requestId"]) => Promise<unknown>) | null;
}) {
  const gt = useGT();
  const [opening, setOpening] = useState(false);
  const draftKey = userInputDraftKey(environmentId, item.threadId, item.requestId);
  const keepsReply = usePendingUserInputAnswers((answers) =>
    Object.values(answers[draftKey] ?? {}).some(({ customAnswer }) => customAnswer?.trim()),
  );
  const hint =
    item.responseMode === "message"
      ? gt`Opens the question again. The agent gets your answer as a message.`
      : gt`The agent no longer waits for this question. Your answer goes out as an ordinary message that quotes it.`;
  return (
    <div data-v2-item-type="user_input_request" className="flex items-start gap-2.5 py-1">
      <CircleHelpIcon aria-hidden className="mt-3 size-4 shrink-0 text-warning" />
      <div className="flex min-w-0 max-w-full items-center gap-4 rounded-xl border border-border px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="line-clamp-2 text-sm font-semibold wrap-anywhere" dir="auto">
            {/* A card that does not block adds what the agent assumes in a paragraph of its own. */}
            {item.questions[0]?.question.split("\n\n")[0]}
          </p>
          <p className="text-xs text-muted-foreground">
            {item.responseMode === "message" ? (
              <T>You dismissed this question.</T>
            ) : (
              <T>This question got no answer.</T>
            )}
            {keepsReply && onReopen !== null ? (
              <>
                {" "}
                <T>Your unsent reply is kept with it.</T>
              </>
            ) : null}
          </p>
        </div>
        {onReopen === null ? null : (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={opening}
                onClick={() => {
                  setOpening(true);
                  void onReopen(item.requestId).finally(() => setOpening(false));
                }}
              />
            }
            label={hint}
          >
            <T>Answer after all</T>
          </SharedTooltipTrigger>
        )}
      </div>
    </div>
  );
}
