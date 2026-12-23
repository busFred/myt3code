import { useGT } from "gt-react";
import { PanelLeftOpenIcon } from "lucide-react";
import { useEffect } from "react";

import type { ToolTab } from "../chatPaneLayout.logic";
import { isElectron } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { registerCommands } from "../shortcuts/dispatcher";
import { closePopout, type PoppedOutTool, type ThreadPopout } from "../threadPopoutStore";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import { ToolTabIcon, useToolTabTitle } from "./toolTab/toolTabLabel";
import { ToolTabView, useToolThread } from "./toolTab/ToolTabView";
import { Button } from "./ui/button";

export { ensurePierreIconSprite } from "../pierre-icons";

/** One tool of a thread in a window of its own, with the way back to the main window. */
export function ToolPopoutView({
  popout,
  tool: { surfaceId },
  named,
}: {
  readonly popout: ThreadPopout;
  readonly tool: PoppedOutTool;
  /** Whether the native window may show what it holds. */
  readonly named: boolean;
}) {
  const gt = useGT();
  const { threadRef } = popout;
  const tab: ToolTab = { kind: "tool", threadRef, surfaceId };
  const title = useToolTabTitle(tab);
  const { shell } = useToolThread(threadRef);
  const editorLayout = useClientSettings((settings) => settings.layoutMode) === "vscode";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window when the layout that has tool tabs is turned off, since the right panel then draws the tool
  useEffect(() => {
    if (!editorLayout) closePopout(popout);
  }, [editorLayout, popout]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns this window's close keys: they bring the tab back, so nothing in the tool is lost
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      closePopout(popout);
    };
    return registerCommands(
      { "rightPanel.close": close, "terminal.close": close },
      { view: popout.window, capture: true, context: () => ({ rightPanelOpen: true }) },
    );
  }, [popout]);
  if (!editorLayout) return null;
  return (
    <>
      {named ? <title>{title}</title> : null}
      <header
        className={cn(
          "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b border-border px-3 text-sm",
          isElectron && "wco:pr-(--workspace-native-controls-inset)",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <ToolTabIcon tab={tab} />
        <span className="truncate font-medium">{title}</span>
        <span className="min-w-0 truncate text-muted-foreground">
          {shell?.title ?? gt`New thread`}
        </span>
        <span className="ms-auto shrink-0 [-webkit-app-region:no-drag]">
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              closePopout(popout);
              void window.desktopBridge?.revealWindow();
            }}
          >
            <PanelLeftOpenIcon />
            {gt`Return to main window`}
          </Button>
        </span>
      </header>
      <div
        {...workspaceAreaProps("panel", 4, gt`Workspace panel: ${{ title }}`)}
        data-preview-panel-mode="inline"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none"
      >
        <div className="flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>
          <ToolTabView threadRef={threadRef} surfaceId={surfaceId} visible focused />
        </div>
      </div>
    </>
  );
}
