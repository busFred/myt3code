import { useAtomValue } from "@effect/atom-react";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import type * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import { useState, useEffect } from "react";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn, isMacPlatform } from "~/lib/utils";
import { openInMainWindow } from "~/settingsWindow/mainWindow";
import { environmentPresentations } from "~/state/presentation";
import { useHasBeenShown } from "~/ownWindowPage";
import { everywhereEntriesAtom } from "~/settingsWindow/everywhere/copyAtoms";
import { collectLimitGroups } from "./limitGroups";
import { LimitsTable } from "./LimitsTable";
import { useFittedHeight } from "./useFittedHeight";
import { useLimitsRefresh } from "./useLimitsRefresh";

/** Every account's usage limits, one line each, in a window or browser tab of their own. */
export function LimitsWindow({
  presentationsAtom = environmentPresentations.presentationsWithProvidersAtom,
}: {
  readonly presentationsAtom?: Atom.Atom<LimitPresentations>;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const [openedAt] = useState(() => Date.now());
  const shown = useHasBeenShown();
  const now = Math.max(openedAt, Date.parse(`${useNowMinute(shown)}:00Z`));
  const presentations = useAtomValue(presentationsAtom);
  const { connected, refreshing, refresh } = useLimitsRefresh(presentations, now, shown);
  const groups = collectLimitGroups(
    presentations,
    now,
    (driver) => providerClients.get(driver)?.label ?? String(driver),
    m,
    useAtomValue(everywhereEntriesAtom),
  );
  const [scroller, content] = useFittedHeight(shown && groups.length > 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop app keeps a prepared window only once its page is there
  useEffect(() => void window.desktopBridge?.ownPageReady?.(), []);
  return (
    <div className="flex h-dvh min-h-0 w-full flex-col bg-background text-foreground">
      <title>{gt`Limits`}</title>
      <header
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/70 pe-(--workspace-controls-right)",
          isElectron && "drag-region",
          isElectron && isMacPlatform(navigator.platform)
            ? "h-13 ps-(--desktop-window-controls-inset)"
            : "h-[max(2.25rem,var(--native-titlebar-height,0px))] ps-3.5",
        )}
      >
        <h1 className="truncate text-sm font-semibold">
          {showUsed ? gt`Limits used` : gt`Usage left`}
        </h1>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              className="[-webkit-app-region:no-drag]"
              aria-label={gt`Refresh limits`}
              aria-busy={refreshing}
              disabled={refreshing || !connected}
              onClick={refresh}
            />
          }
          label={gt`Refresh limits`}
          side="bottom"
        >
          <RefreshIcon size="sm" refreshing={refreshing} />
        </SharedTooltipTrigger>
      </header>
      <main
        ref={scroller}
        className="min-h-0 flex-1 scrollbar-gutter-both overflow-x-hidden overflow-y-auto"
      >
        <div ref={content} className="mx-auto max-w-4xl pb-2">
          {groups.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted-foreground">
              {connected ? gt`No limits reported.` : gt`Connect an environment to see limits.`}
            </p>
          ) : (
            <LimitsTable groups={groups} now={now} />
          )}
          <div className="pt-2">
            <Button size="xs" variant="ghost-muted" onClick={() => void openInMainWindow("/usage")}>
              <T>Usage</T>
            </Button>
          </div>
        </div>
      </main>
    </div>
  );
}
