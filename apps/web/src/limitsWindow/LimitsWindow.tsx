import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import type { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { providerClients } from "~/components/settings/providerDriverMeta";
import { RedactedSensitiveText } from "~/components/settings/RedactedSensitiveText";
import { Button } from "~/components/ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "~/components/ui/preview-card";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { AccountChip } from "~/components/usage/UsageLimitsPooled";
import { barColor } from "~/components/usage/UsageLimits";
import { isElectron } from "~/env";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings, usePrimarySettings } from "~/hooks/useSettings";
import { cn, isMacPlatform } from "~/lib/utils";
import { openInMainWindow } from "~/settingsWindow/mainWindow";
import { environmentPresentations } from "~/state/presentation";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { collectLimitGroups, type LimitCell, type LimitGroup, type LimitLine } from "./limitGroups";
import { useFittedHeight } from "./useFittedHeight";
import { useLimitsRefresh } from "./useLimitsRefresh";

/** Groups with up to this many limits share their columns, so the bars line up down the window. */
const SHARED_COLUMNS = 3;
const NAME_WIDTH = 88;
const CELL_WIDTH = 126;
/** The scrollbar's room and the padding, on both sides. */
const PAGE_GUTTER = 28;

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
  const now = Math.max(openedAt, Date.parse(`${useNowMinute()}:00Z`));
  const presentations = useAtomValue(presentationsAtom);
  const { connected, refreshing, refresh } = useLimitsRefresh(presentations, now);
  const groups = collectLimitGroups(
    presentations,
    now,
    (driver) => providerClients.get(driver)?.label ?? String(driver),
    m,
  );
  const [scroller, content] = useFittedHeight(groups.length > 0);
  const shared = Math.max(
    1,
    ...groups.map(({ heads }) => heads.length).filter((count) => count <= SHARED_COLUMNS),
  );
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
          {showUsed ? gt`Limits used` : gt`Limits left`}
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
            groups.map((group) => (
              <Group
                key={group.key}
                group={group}
                columns={group.heads.length > SHARED_COLUMNS ? group.heads.length : shared}
                showUsed={showUsed}
                now={now}
              />
            ))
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

function Group({
  group,
  columns,
  showUsed,
  now,
}: {
  readonly group: LimitGroup;
  readonly columns: number;
  readonly showUsed: boolean;
  readonly now: number;
}) {
  // The columns grow with the size of the interface's text.
  const scale = useClientSettings((settings) => settings.fontSizeInterface) / 16;
  const wide = useMediaQuery({
    min: Math.ceil(PAGE_GUTTER + (NAME_WIDTH + columns * CELL_WIDTH) * scale),
  });
  const grid = wide
    ? { gridTemplateColumns: `minmax(5.5rem, 0.75fr) repeat(${columns}, minmax(0, 1fr))` }
    : undefined;
  return (
    <section aria-label={group.label}>
      <div
        className="grid items-baseline gap-x-2 border-b border-border px-2 pt-3 pb-1.5"
        style={grid}
      >
        <h2 className="truncate text-sm font-semibold">{group.label}</h2>
        {wide
          ? group.heads.map((head, index) => (
              <span
                // oxlint-disable-next-line react/no-array-index-key -- two limits can have one name; their order is their identity here
                key={index}
                aria-hidden
                className="truncate text-xs text-muted-foreground"
              >
                {head}
              </span>
            ))
          : null}
      </div>
      <ul>
        {group.lines.map((line) => (
          <li
            key={line.key}
            className={cn(
              "px-2",
              wide ? "grid min-h-7.5 items-center gap-x-2" : "border-b border-border/50 py-1.5",
            )}
            style={grid}
          >
            <AccountName line={line} />
            {wide ? (
              line.cells.map((cell) => (
                <Cell key={cell.key} {...{ cell, line, group, showUsed, now }} />
              ))
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(13.5rem,100%),1fr))] gap-x-5">
                {line.cells.map((cell) => (
                  <Cell key={cell.key} {...{ cell, line, group, showUsed, now }} labeled />
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AccountName({ line: { account, name, detail } }: { readonly line: LimitLine }) {
  const gt = useGT();
  const text = (
    <>
      {name === null ? null : <span className="truncate">{name}</span>}
      {name === null && account?.email ? <AccountChip email={account.email} /> : null}
      {detail === undefined ? null : (
        <span className="truncate text-xs text-muted-foreground">{detail}</span>
      )}
    </>
  );
  if (!account) return <span className="flex min-w-0 items-baseline gap-1.5 text-sm">{text}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <PreviewCard>
        <PreviewCardTrigger
          delay={250}
          render={
            <button
              type="button"
              className="flex max-w-full min-w-0 cursor-default items-center gap-1.5 rounded-sm text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          {text}
        </PreviewCardTrigger>
        <PreviewCardPopup side="bottom">
          <AccountCard account={account} />
        </PreviewCardPopup>
      </PreviewCard>
      {name === null ? (
        <RedactedSensitiveText
          value={account.email}
          ariaLabel={gt`Toggle account email visibility`}
          revealTooltip={gt`Click to reveal email`}
          hideTooltip={gt`Click to hide email`}
          className="truncate"
        />
      ) : null}
    </span>
  );
}

function AccountCard({ account }: { readonly account: LimitAccount }) {
  const gt = useGT();
  const machines = account.environments.map(({ label }) => label).join(", ");
  return (
    <div className="flex max-w-xs flex-col items-start gap-1 px-3 py-2 text-xs">
      <p className="text-sm font-medium">
        {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
      </p>
      <RedactedSensitiveText
        value={account.email}
        ariaLabel={gt`Toggle account email visibility`}
        revealTooltip={gt`Click to reveal email`}
        hideTooltip={gt`Click to hide email`}
      />
      {account.plan ? <p className="text-muted-foreground">{account.plan}</p> : null}
      <p className="text-muted-foreground empty:hidden">{machines || account.sourceLabel}</p>
    </div>
  );
}

function Cell({
  cell: { label, remaining, resetsAt, reason },
  line,
  group,
  showUsed,
  now,
  labeled = false,
}: {
  readonly cell: LimitCell;
  readonly line: LimitLine;
  readonly group: LimitGroup;
  readonly showUsed: boolean;
  readonly now: number;
  /** Names the limit in the line, where there are no column heads. */
  readonly labeled?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const caption = (
    <span className={labeled ? "w-24 shrink-0 truncate text-xs text-muted-foreground" : "sr-only"}>
      {label}
    </span>
  );
  if (remaining === null) {
    return (
      <div className="flex min-h-6 min-w-0 items-center gap-1.5">
        {caption}
        <SharedTooltipTrigger
          render={
            <span
              tabIndex={0}
              className="w-10 rounded-sm text-end text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={reason}
        >
          <span aria-hidden>–</span>
          <span className="sr-only">{reason}</span>
        </SharedTooltipTrigger>
      </div>
    );
  }
  const shown = usageLimitDisplayPercent(remaining, showUsed);
  const resetsIn = Date.parse(resetsAt ?? "") - now;
  const color =
    normalizeProviderAccentColor(line.account?.accentColor) ??
    (group.driver === undefined ? "var(--primary)" : barColor(group.driver));
  const usedUp = remaining === 0;
  return (
    <div className="flex min-h-6 min-w-0 items-center gap-1.5 tabular-nums">
      {caption}
      <span
        className={cn(
          "w-10 shrink-0 text-end text-sm font-semibold",
          usedUp && "text-error-foreground",
        )}
      >
        {shown}%
      </span>
      <span
        aria-hidden
        className="h-1.75 max-w-16 min-w-4 flex-1 overflow-hidden rounded-full bg-foreground/12 forced-colors:outline"
      >
        <span
          className="block h-full opacity-65 forced-colors:bg-[Highlight]! forced-colors:opacity-100"
          style={{ width: `${shown}%`, backgroundColor: color }}
        />
      </span>
      {resetsAt === undefined || !Number.isFinite(resetsIn) ? (
        <span className="w-13.5 shrink-0" />
      ) : (
        <SharedTooltipTrigger
          render={
            <span
              className={cn(
                "w-13.5 shrink-0 text-xs whitespace-nowrap",
                usedUp ? "text-error-foreground" : "text-muted-foreground",
              )}
            />
          }
          label={gt`Resets ${{ time: formatDateTimeTimestamp(resetsAt, timestampFormat) }}`}
        >
          {formatDuration(resetsIn, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}
