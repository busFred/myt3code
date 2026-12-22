import { getTerminalLabel, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useGT, useMessages } from "gt-react";

import type { ToolTab } from "../../chatPaneLayout.logic";
import { useTheme } from "../../hooks/useTheme";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useKnownTerminalSessions } from "../../state/terminalSessions";
import {
  previewFaviconOf,
  SIDE_CHAT_STATE_LABELS,
  SurfaceIcon,
  surfaceTitle,
} from "../RightPanelTabs";
import { useSubagentsStatus } from "./useSubagentsStatus";

const SUBAGENTS_STATUS_LABELS = {
  approval: SIDE_CHAT_STATE_LABELS["needs approval"],
  user_input: SIDE_CHAT_STATE_LABELS["needs input"],
  running: SIDE_CHAT_STATE_LABELS.running,
} as const;

export function useToolSurface(tab: ToolTab | null): RightPanelSurface | null {
  return useRightPanelStore((state) =>
    tab === null
      ? null
      : (selectThreadRightPanelState(state.byThreadKey, tab.threadRef).surfaces.find(
          (surface) => surface.id === tab.surfaceId,
        ) ?? null),
  );
}

/** The names of a terminal tab's sessions; empty for any other tool. */
export function useTerminalTabLabels(tab: ToolTab | null): ReadonlyMap<string, string> {
  const m = useMessages();
  const surface = useToolSurface(tab);
  const isTerminal = surface?.kind === "terminal";
  const sessions = useKnownTerminalSessions({
    environmentId: isTerminal && tab ? tab.threadRef.environmentId : null,
    threadId: isTerminal && tab ? tab.threadRef.threadId : null,
  });
  return new Map(
    (isTerminal ? surface.terminalIds : []).map((id) => {
      const session = sessions?.find(
        ({ target }) => target.terminalId === id && target.threadId === tab?.threadRef.threadId,
      );
      return [
        id,
        session
          ? resolveTerminalSessionLabel(id, session.state.summary, m)
          : getTerminalLabel(id, m),
      ];
    }),
  );
}

/** The tab's name, empty when `tab` is null. */
export function useToolTabTitle(tab: ToolTab | null): string {
  const gt = useGT();
  const m = useMessages();
  const surface = useToolSurface(tab);
  const previews = useThreadPreviewState(tab?.threadRef ?? null);
  const labels = useTerminalTabLabels(tab);
  if (tab === null) return "";
  return surface ? surfaceTitle(surface, previews.sessions, labels, m) : gt`Closed tool`;
}

export function ToolTabIcon({ tab }: { tab: ToolTab }) {
  const surface = useToolSurface(tab);
  const previews = useThreadPreviewState(tab.threadRef);
  const { resolvedTheme } = useTheme();
  const m = useMessages();
  const subagentsStatus = useSubagentsStatus(surface?.kind === "subagents" ? tab.threadRef : null);
  if (surface === null) return null;
  const favicon = previewFaviconOf(surface, previews.sessions, previews.desktopByTabId);
  return (
    <span className="relative inline-flex shrink-0">
      <SurfaceIcon
        surface={surface}
        previewUrl={favicon.url}
        previewCapturedUrl={favicon.capturedUrl}
        theme={resolvedTheme}
        environmentId={tab.threadRef.environmentId}
        pullRequestStatusSeed={undefined}
        subagentsStatus={subagentsStatus}
      />
      {subagentsStatus ? (
        <span className="sr-only">{m(SUBAGENTS_STATUS_LABELS[subagentsStatus])}</span>
      ) : null}
    </span>
  );
}
