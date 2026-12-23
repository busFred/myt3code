import {
  CHAT_LINE_WIDTH_STEP,
  HIGHEST_CHAT_MIN_LINE_WIDTH,
  LOWEST_CHAT_MIN_LINE_WIDTH,
  MAX_CHAT_LINE_WIDTH,
  MIN_CHAT_LINE_WIDTH,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { Columns2Icon, MinusIcon, PlusIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useId } from "react";

import { updateClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useChatCanvas } from "./ChatCanvasContext";
import { useComposerMenuProps } from "./composerEventScope";

function StepButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="outline"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

/** Splits chats into columns and sets their line width, beside the numbers this pane shows. */
export function ChatColumnsControl() {
  const gt = useGT();
  const columns = useChatCanvas()?.columns ?? null;
  const menuProps = useComposerMenuProps();
  const shortestId = useId();
  if (!columns) return null;
  const { count, maxCount, chars, maxChars, request } = columns;
  // A pane with room for one narrow column, such as a phone's, leaves nothing to choose.
  if (maxCount === 1 && maxChars <= MIN_CHAT_LINE_WIDTH) return null;

  const setCount = (chatColumns: number) =>
    void updateClientSettings({ chatColumns, chatColumnsFit: false });
  const setLineWidth = (next: number) =>
    void updateClientSettings({
      chatLineWidth: Math.max(MIN_CHAT_LINE_WIDTH, Math.min(maxChars, next)),
    });
  const shortest = request.minLineWidth;
  const setShortest = (width: number) =>
    void updateClientSettings({
      chatMinLineWidth: Math.max(
        LOWEST_CHAT_MIN_LINE_WIDTH,
        Math.min(HIGHEST_CHAT_MIN_LINE_WIDTH, width),
      ),
    });
  // A chat width preset can sit between two steps, or past the slider's end.
  const stepDown = Math.ceil(chars / CHAT_LINE_WIDTH_STEP - 1) * CHAT_LINE_WIDTH_STEP;
  const stepUp = Math.floor(chars / CHAT_LINE_WIDTH_STEP + 1) * CHAT_LINE_WIDTH_STEP;
  const progress =
    (Math.max(MIN_CHAT_LINE_WIDTH, Math.min(MAX_CHAT_LINE_WIDTH, chars)) - MIN_CHAT_LINE_WIDTH) /
    (MAX_CHAT_LINE_WIDTH - MIN_CHAT_LINE_WIDTH);
  const missing = !request.fit && request.columns > count;
  const label = gt`Columns and line width`;

  return (
    <div className="ms-auto flex shrink-0 items-center" data-composer-context-control>
      <Popover>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-label={`${label}: ${count} × ${chars}`}
                />
              }
            />
          }
          label={label}
        >
          <Columns2Icon aria-hidden />
          <span className="tabular-nums">
            {count} × {chars}
          </span>
        </SharedTooltipTrigger>
        <PopoverPopup {...menuProps} side="top" align="end" width="sm" padding="compact">
          <div className="flex flex-col gap-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <T>Columns</T>
              <div className="flex items-center gap-1">
                <StepButton
                  label={gt`Fewer columns`}
                  disabled={count <= 1}
                  onClick={() => setCount(count - 1)}
                >
                  <MinusIcon />
                </StepButton>
                <output className="w-8 text-center tabular-nums">{count}</output>
                <StepButton
                  label={gt`More columns`}
                  disabled={count >= maxCount}
                  onClick={() => setCount(count + 1)}
                >
                  <PlusIcon />
                </StepButton>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <T>Line width</T>
              <output className="text-muted-foreground tabular-nums">
                {gt`${{ count: chars }} characters`}
              </output>
            </div>
            <div className="flex items-center gap-2">
              <StepButton
                label={gt`Narrower lines`}
                disabled={chars <= MIN_CHAT_LINE_WIDTH}
                onClick={() => setLineWidth(stepDown)}
              >
                <MinusIcon />
              </StepButton>
              <input
                type="range"
                aria-label={gt`Characters per line`}
                className="settings-slider min-w-0 flex-1"
                style={
                  {
                    "--settings-slider-progress": `${progress * 100}%`,
                    "--settings-slider-fill-offset": `${0.5 - progress}rem`,
                  } as CSSProperties
                }
                min={MIN_CHAT_LINE_WIDTH}
                max={MAX_CHAT_LINE_WIDTH}
                step={CHAT_LINE_WIDTH_STEP}
                value={chars}
                onChange={(event) => setLineWidth(Number(event.currentTarget.value))}
              />
              <StepButton
                label={gt`Wider lines`}
                disabled={chars >= maxChars}
                onClick={() => setLineWidth(stepUp)}
              >
                <PlusIcon />
              </StepButton>
            </div>
            <label className="flex cursor-pointer items-center gap-2 py-0.5">
              <Checkbox
                checked={request.fit}
                onCheckedChange={(checked) =>
                  void updateClientSettings({ chatColumnsFit: checked, chatColumns: count })
                }
              />
              <T>As many columns as fit</T>
            </label>
            {request.fit ? null : (
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={shortestId}>
                  <T>Fewest characters per line</T>
                </label>
                <div className="flex items-center gap-1">
                  <StepButton
                    label={gt`Allow shorter lines`}
                    disabled={shortest <= LOWEST_CHAT_MIN_LINE_WIDTH}
                    onClick={() => setShortest(shortest - CHAT_LINE_WIDTH_STEP)}
                  >
                    <MinusIcon />
                  </StepButton>
                  <output id={shortestId} className="w-8 text-center tabular-nums">
                    {shortest}
                  </output>
                  <StepButton
                    label={gt`Drop a column sooner`}
                    disabled={shortest >= HIGHEST_CHAT_MIN_LINE_WIDTH}
                    onClick={() => setShortest(shortest + CHAT_LINE_WIDTH_STEP)}
                  >
                    <PlusIcon />
                  </StepButton>
                </div>
              </div>
            )}
            {missing ? (
              <p role="status" className="text-xs text-muted-foreground">
                {gt`You asked for ${{ count: request.columns }} columns. They come back when this chat is wide enough for ${{ chars: shortest }} characters per line.`}
              </p>
            ) : count > 1 ? (
              <p className="text-xs text-muted-foreground">
                <T>Read down each column, then the next. They scroll together.</T>
              </p>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
