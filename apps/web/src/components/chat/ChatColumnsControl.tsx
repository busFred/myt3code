import {
  CHAT_LINE_WIDTH_STEP,
  MAX_CHAT_LINE_WIDTH,
  MIN_CHAT_LINE_WIDTH,
  type ChatColumnsButtonScope,
} from "@t3tools/contracts/settings";
import { part, plural, T, useGT } from "gt-react";
import { Columns2Icon, MinusIcon, PlusIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useChatCanvas } from "./ChatCanvasContext";
import {
  resetOwnChatColumns,
  setEveryChatColumns,
  setOwnChatColumns,
  useHasOwnChatColumns,
} from "./chatColumnsStore";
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
  const canvas = useChatCanvas();
  const columns = canvas?.columns ?? null;
  const chatKey = canvas?.chatKey ?? "";
  const hasOwn = useHasOwnChatColumns(chatKey);
  const defaultScope = useClientSettings((settings) => settings.chatColumnsButtonScope);
  const [pickedScope, setPickedScope] = useState<ChatColumnsButtonScope | null>(null);
  const menuProps = useComposerMenuProps();
  if (!columns || chatKey === "") return null;
  const { count, maxCount, chars, maxChars, request } = columns;
  // A pane with room for one narrow column, such as a phone's, leaves nothing to choose.
  if (maxCount === 1 && maxChars <= MIN_CHAT_LINE_WIDTH && !(request.columns > 1)) return null;

  const scope = pickedScope ?? defaultScope;
  const change = (next: { readonly columns?: number; readonly lineWidth?: number }) => {
    const choice = {
      columns: request.columns,
      lineWidth: request.lineWidth,
      ...next,
      fit: next.columns === undefined && request.fit,
    };
    if (scope === "tab") setOwnChatColumns(chatKey, choice);
    else setEveryChatColumns(choice);
  };
  const setCount = (next: number) => change({ columns: next });
  const setLineWidth = (next: number) =>
    change({ lineWidth: Math.max(MIN_CHAT_LINE_WIDTH, Math.min(maxChars, next)) });
  // A chat width preset can sit between two steps, or past the slider's end.
  const stepDown = Math.ceil(chars / CHAT_LINE_WIDTH_STEP - 1) * CHAT_LINE_WIDTH_STEP;
  const stepUp = Math.floor(chars / CHAT_LINE_WIDTH_STEP + 1) * CHAT_LINE_WIDTH_STEP;
  const progress =
    (Math.max(MIN_CHAT_LINE_WIDTH, Math.min(MAX_CHAT_LINE_WIDTH, chars)) - MIN_CHAT_LINE_WIDTH) /
    (MAX_CHAT_LINE_WIDTH - MIN_CHAT_LINE_WIDTH);
  const missing = !request.fit && request.columns > count;
  const label = gt`Columns and line width`;
  const hint = missing
    ? gt`${{ asked: request.columns }} columns, ${plural(
        { count },
        { one: part`${{ count }} fits here`, other: part`${{ count }} fit here` },
      )}`
    : label;

  return (
    <div className="ms-auto flex shrink-0 items-center" data-composer-context-control>
      <Popover onOpenChange={(open) => open && setPickedScope(null)}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-label={`${hint}: ${count} × ${chars}`}
                />
              }
            />
          }
          label={hint}
        >
          <Columns2Icon aria-hidden />
          <span className="tabular-nums group-data-[compact]/composer-context:@max-[15rem]/composer-surface:hidden">
            {count} × {chars}
          </span>
        </SharedTooltipTrigger>
        <PopoverPopup {...menuProps} side="top" align="end" width="lg" padding="compact">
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
            {missing ? (
              <p role="status" className="text-xs text-muted-foreground">
                {gt`Too narrow for ${{ count: request.columns }} columns.`}
              </p>
            ) : null}
            <ToggleGroup
              aria-label={gt`What this changes`}
              className="w-full *:flex-1"
              value={[scope]}
              onValueChange={([next]) => {
                if (next === "tab" || next === "every") setPickedScope(next);
              }}
            >
              <Toggle value="tab">
                <T>Only this tab</T>
              </Toggle>
              <Toggle value="every">
                <T>Every chat</T>
              </Toggle>
            </ToggleGroup>
            {hasOwn ? (
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <T>This tab differs from your settings.</T>
                <Button
                  type="button"
                  size="xs"
                  variant="link"
                  onClick={() => resetOwnChatColumns(chatKey)}
                >
                  <T>Reset</T>
                </Button>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
