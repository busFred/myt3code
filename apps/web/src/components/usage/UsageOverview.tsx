import type { UsageProviderKind, UsageSummaryInput } from "@t3tools/contracts/usage";
import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import { usageLoadingState } from "@t3tools/client-runtime/state/usage-progress";
import {
  formatCount,
  formatDayShort,
  formatPercent,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import { formatCacheSavings, usageSourceMessages } from "@t3tools/shared/usageFormatCopy";
import {
  isModelCostUnknown,
  type DailyTotals,
  type HourlyTotals,
  type MergedUsage,
} from "@t3tools/shared/usageMerge";
import { InfoIcon } from "lucide-react";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  breakdownHourLabel,
  costTypeSegments,
  modelShare,
  speedCostSegments,
  tokenTypeSegments,
  usageTable,
} from "./usageBreakdown";
import { SpeedPremium } from "./UsageModelDialog";
import { UsageProviderChart } from "./UsageProviderChart";
import {
  PROVIDER_ORDER,
  PROVIDER_PRESENTATION,
  providersWithUsage,
  rankProvidersByMetric,
} from "./usageProviders";
import { UsageShareBar } from "./UsageShareBar";

function usageLoading(
  showingKept: boolean,
  selectedEnvironments: Parameters<typeof usageLoadingState>[0],
  refreshingUsage: boolean,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
) {
  if (showingKept) {
    return { partial: true, everyProvider: true, providers: new Set<UsageProviderKind>() };
  }
  const state = usageLoadingState(selectedEnvironments, refreshingUsage);
  const providers = new Set([...state.providers].filter((p) => !hiddenProviders.has(p)));
  return {
    partial: state.everyProvider || providers.size > 0,
    everyProvider: state.everyProvider,
    providers,
  };
}

/** Usage → Tokens and Cost: low enough for a dozen models without scrolling. */
export function UsageOverview({
  merged,
  shownWindow,
  hour12,
  days,
  hours,
  showingKept,
  metric,
  selectedEnvironments,
  hiddenProviders,
  refreshingUsage,
  showChatGptSharing,
  onSelectModel,
}: {
  readonly merged: MergedUsage;
  readonly shownWindow: UsageSummaryInput;
  readonly hour12: boolean;
  readonly days: readonly string[];
  readonly hours: readonly string[];
  readonly showingKept: boolean;
  readonly metric: "tokens" | "cost";
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly refreshingUsage: boolean;
  readonly showChatGptSharing: boolean;
  readonly onSelectModel: (key: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const [breakdown, setBreakdown] = useState<"model" | "time">("model");
  const shownHourly = shownWindow.resolution === "hour";
  const loading = usageLoading(showingKept, selectedEnvironments, refreshingUsage, hiddenProviders);
  // Copy the primitive; JSX reads of loading.partial would merge all derivations into one compiler cache
  // scope.
  const loadingPartial = loading.partial === true;
  const unpricedShare = formatPercent(merged.costQuality.unpricedShare, undefined, locale);
  const loadingProviders = new Set(
    PROVIDER_ORDER.filter((provider) => loading.everyProvider || loading.providers.has(provider)),
  );
  const providersWithData = new Set(providersWithUsage(merged.providers));
  // Only loading.providers excludes hidden providers without data. Filter a fresh array so the compiler can
  // cache independently.
  const activeProviders = [...PROVIDER_ORDER].filter(
    (provider) => providersWithData.has(provider) || loading.providers.has(provider),
  );
  const chartLoadingProviders = new Set(
    activeProviders.filter((provider) => loadingProviders.has(provider)),
  );
  const sourceMessages = usageSourceMessages(
    selectedEnvironments.flatMap(
      (environment) =>
        environment.summary?.sources.filter(
          (source) => !hiddenProviders.has(source.fingerprint.provider),
        ) ?? [],
    ),
    m,
  );
  const breakdownPeriods: readonly (DailyTotals | HourlyTotals)[] = (
    shownHourly ? merged.hourly : merged.daily
  ).toReversed();
  const rankedProviders = rankProvidersByMetric(activeProviders, merged.providers, metric);

  const table = usageTable(rankedProviders, merged.models, metric);
  const tokens = formatTokens(merged.totalTokens, locale);
  const cost = formatUsd(merged.costUsd, locale);
  const tokensFigure = (
    <Figure
      value={tokens}
      unit={gt`tokens`}
      large={metric === "tokens"}
      loading={loadingPartial}
      hint={
        <dl className="grid grid-cols-[auto_auto] gap-x-4 tabular-nums">
          {[
            [gt`Processed tokens`, merged.totalTokens],
            [gt`Cached input`, merged.cachedInputTokens],
            [gt`Uncached input`, merged.uncachedInputTokens],
            [gt({ context: "output tokens" })`Output`, merged.outputTokens],
          ].map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="text-end">{formatTokens(Number(value), locale)}</dd>
            </div>
          ))}
        </dl>
      }
    />
  );
  const costFigure = (
    <span className="inline-flex items-baseline gap-1">
      <Figure
        value={cost}
        unit={gt`cost`}
        large={metric === "cost"}
        loading={loadingPartial}
        hint={gt`API estimate`}
      />
      {merged.costQuality.unpricedShare > 0 ? (
        <Popover>
          <PopoverTrigger
            openOnHover
            render={<InlineButton tone="muted" />}
            className="self-center"
            aria-label={gt`Unpriced usage details`}
          >
            <InfoIcon className="size-3" aria-hidden />
          </PopoverTrigger>
          <PopoverPopup side="top" tooltipStyle>
            <T>
              API estimate excludes <Var>{unpricedShare}</Var> unpriced records.
            </T>
          </PopoverPopup>
        </Popover>
      ) : null}
    </span>
  );

  return (
    <div aria-busy={loadingPartial} className="flex flex-col">
      {sourceMessages.map((message) => (
        <p key={message} className="mb-2 text-sm text-muted-foreground">
          {message}
        </p>
      ))}
      <div className="mb-1 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
        {metric === "tokens" ? tokensFigure : costFigure}
        <Figure
          value={formatCount(merged.sessions, locale)}
          unit={merged.sessions === 1 ? gt`session` : gt`sessions`}
          loading={loadingPartial}
        />
        {metric === "tokens" ? costFigure : tokensFigure}
        {merged.costQuality.cacheSavingsStatus === "unavailable" ? null : (
          <Figure
            value={formatCacheSavings(merged.costQuality, m, locale)}
            unit={gt`saved by the cache`}
            loading={loadingPartial}
          />
        )}
        {showChatGptSharing ? (
          <span className="ms-auto inline-flex items-center gap-2 self-center text-xs text-muted-foreground">
            <T>ChatGPT shared usage</T>
            <ChatGptUsageButton size="xs" />
          </span>
        ) : null}
      </div>

      <h2 className="sr-only">
        {shownHourly
          ? metric === "tokens"
            ? gt`Hourly processed tokens`
            : gt`Hourly cost`
          : metric === "tokens"
            ? gt`Daily processed tokens`
            : gt`Daily cost`}
      </h2>
      <UsageProviderChart
        low
        providers={activeProviders}
        loadingProviders={chartLoadingProviders}
        days={days}
        daily={merged.daily}
        hours={hours}
        hourly={merged.hourly}
        metric={metric}
        referenceTime={shownWindow.untilTime}
        resolution={shownHourly ? "hour" : "day"}
        timeZone={shownWindow.timeZone}
        hour12={hour12}
      />

      {/* In a narrow window the switch goes below the bars. */}
      <div className="mt-2 mb-1 flex flex-wrap items-center gap-x-6 gap-y-1">
        {merged.totalTokens > 0 ? (
          <div
            className={cn(
              "flex min-w-0 grow basis-160 flex-wrap gap-x-10 gap-y-2 *:min-w-72 *:flex-1",
              figureClass(loadingPartial),
            )}
          >
            {metric === "tokens" ? (
              <UsageShareBar
                low
                label={gt`Tokens by type`}
                segments={tokenTypeSegments(merged)}
                format={(value) => formatTokens(value, locale)}
              />
            ) : (
              <>
                <UsageShareBar
                  low
                  label={gt`Cost by type`}
                  segments={costTypeSegments(merged.categoryCost)}
                  format={(value: number) => formatUsd(value, locale)}
                />
                {merged.speedCost.fast + merged.speedCost.ultrafast > 0 ? (
                  <UsageShareBar
                    low
                    label={gt`Cost by speed`}
                    segments={speedCostSegments(merged.speedCost)}
                    format={(value: number) => formatUsd(value, locale)}
                    aside={<SpeedPremium premiumUsd={merged.speedCost.premium} />}
                  />
                ) : null}
              </>
            )}
          </div>
        ) : null}
        <ToggleGroup
          aria-label={gt`Usage breakdown`}
          variant="segmented"
          className="ms-auto"
          value={[breakdown]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "model" || value === "time") setBreakdown(value);
          }}
        >
          {(
            [
              { value: "model", label: gt`Model` },
              { value: "time", label: shownHourly ? gt`Hour` : gt`Day` },
            ] as const
          ).map((option) => (
            <Toggle key={option.value} value={option.value}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>

      <section aria-label={gt`Breakdown`}>
        {breakdown === "model" ? (
          <div className="@container/usage-table">
            <table className="w-full text-sm leading-5 whitespace-nowrap">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="px-2 h-6 text-start font-medium">
                    <T>Provider and model</T>
                  </th>
                  <th className={cn(NUMBER, "hidden font-medium @xl/usage-table:table-cell")}>
                    <T>Sessions</T>
                  </th>
                  <th className={cn(NUMBER, "font-medium")}>
                    {metric === "tokens" ? gt`Cost` : gt`Tokens`}
                  </th>
                  <th className={cn(NUMBER, "font-medium")}>
                    <span className="@max-xl/usage-table:hidden">
                      {metric === "tokens" ? gt`Share of tokens` : gt`Share of cost`}
                    </span>
                    <span className="@xl/usage-table:hidden">
                      <T context="column heading, percentage share">Share</T>
                    </span>
                  </th>
                  <th className={cn(NUMBER, "pe-2 font-medium")}>
                    {metric === "tokens" ? gt`Tokens` : gt`Cost`}
                  </th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {table.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-muted-foreground">
                      <T>No activity in this window.</T>
                    </td>
                  </tr>
                ) : (
                  table.map(({ provider, models }) => {
                    const totals = merged.providers.find((entry) => entry.provider === provider);
                    const providerLoading = loadingProviders.has(provider);
                    const figures = figureClass(providerLoading);
                    const known = totals !== undefined || !providerLoading;
                    const sessions = known ? formatCount(totals?.sessions ?? 0, locale) : "-";
                    const totalTokens = known
                      ? formatTokens(totals?.totalTokens ?? 0, locale)
                      : "-";
                    const totalCost = known ? formatUsd(totals?.costUsd ?? 0, locale) : "-";
                    const { label, color } = PROVIDER_PRESENTATION[provider];
                    return [
                      <tr
                        key={provider}
                        className="border-b border-border/50 bg-foreground/6 font-semibold"
                      >
                        <th scope="rowgroup" className={NAME}>
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: color }}
                            />
                            <ProviderMark provider={provider} className="size-3.5" />
                            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                              <span className="truncate">{label}</span>
                              <span
                                className={cn(
                                  "text-xs font-normal text-muted-foreground @xl/usage-table:hidden",
                                  figures,
                                )}
                              >
                                {gt`Sessions: ${{ count: sessions }}`}
                              </span>
                            </span>
                          </span>
                        </th>
                        <td className={cn(NUMBER, "hidden @xl/usage-table:table-cell", figures)}>
                          {sessions}
                        </td>
                        <td className={cn(NUMBER, figures)}>
                          {metric === "tokens" ? totalCost : totalTokens}
                        </td>
                        <Share
                          share={
                            known
                              ? ((metric === "tokens" ? totals?.tokenShare : totals?.costShare) ??
                                0)
                              : null
                          }
                          color={color}
                          className={figures}
                        />
                        <td className={cn(NUMBER, "pe-2", figures)}>
                          {metric === "tokens" ? totalTokens : totalCost}
                        </td>
                      </tr>,
                      ...models.map(({ model, rank }) => {
                        const modelCost = isModelCostUnknown(model) ? (
                          <span className="text-muted-foreground">
                            <T>Unpriced</T>
                          </span>
                        ) : (
                          formatUsd(model.costUsd, locale)
                        );
                        const modelTokens = formatTokens(model.totalTokens, locale);
                        const key = `${model.provider}:${model.model}`;
                        return (
                          <tr
                            key={key}
                            className="relative border-b border-border/50 hover:bg-muted/50 has-focus-visible:bg-muted/50 pointer-coarse:h-11"
                          >
                            <td className={cn(NAME, "ps-9.5")}>
                              <SharedTooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    onClick={() => onSelectModel(key)}
                                    className="block max-w-full truncate text-start outline-none after:absolute after:inset-0"
                                  />
                                }
                                label={
                                  metric === "tokens"
                                    ? gt`${{ model: model.model }}: number ${{ rank }} by tokens`
                                    : gt`${{ model: model.model }}: number ${{ rank }} by cost`
                                }
                                side="bottom"
                                align="start"
                              >
                                {model.model}
                              </SharedTooltipTrigger>
                            </td>
                            <td className="hidden @xl/usage-table:table-cell" />
                            <td className={cn(NUMBER, figures)}>
                              {metric === "tokens" ? modelCost : modelTokens}
                            </td>
                            <Share
                              share={modelShare(model, metric)}
                              color={color}
                              className={figures}
                            />
                            <td className={cn(NUMBER, "pe-2", figures)}>
                              {metric === "tokens" ? modelTokens : modelCost}
                            </td>
                          </tr>
                        );
                      }),
                    ];
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            role="region"
            aria-label={gt`Usage breakdown by time`}
            tabIndex={0}
          >
            <table className="w-full text-sm leading-5 whitespace-nowrap">
              <colgroup>
                <col className="w-2/5" />
              </colgroup>
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="h-6 pl-2 font-normal">{shownHourly ? gt`Hour` : gt`Day`}</th>
                  {activeProviders.map((provider) => (
                    <th key={provider} className="h-6 pl-4 text-right font-normal">
                      {PROVIDER_PRESENTATION[provider].label}
                    </th>
                  ))}
                  <th className="h-6 pl-4 text-right font-normal">
                    <T>Total</T>
                  </th>
                  <th className="h-6 pr-2 pl-4 text-right font-normal">
                    <T>Tokens</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {breakdownPeriods.length === 0 ? (
                  <tr>
                    <td
                      colSpan={activeProviders.length + 3}
                      className="py-6 text-center text-muted-foreground"
                    >
                      <T>No activity in this window.</T>
                    </td>
                  </tr>
                ) : (
                  breakdownPeriods.map((period) => (
                    <tr
                      key={"hourStart" in period ? period.hourStart : period.day}
                      className="border-b border-border/50 hover:bg-muted/50"
                    >
                      <td className="h-6 pl-2 text-foreground">
                        {"hourStart" in period
                          ? breakdownHourLabel(
                              period.hourStart,
                              hours,
                              shownWindow.timeZone,
                              hour12,
                              locale,
                            )
                          : formatDayShort(period.day, locale)}
                      </td>
                      {activeProviders.map((provider) => (
                        <td
                          key={provider}
                          className={cn(
                            "h-6 pl-4 text-right text-muted-foreground tabular-nums",
                            figureClass(loadingProviders.has(provider)),
                          )}
                        >
                          {formatUsd(period.byProvider.get(provider)?.costUsd ?? 0, locale)}
                        </td>
                      ))}
                      <td
                        className={cn(
                          "h-6 pl-4 text-right text-foreground tabular-nums",
                          figureClass(loadingPartial),
                        )}
                      >
                        {formatUsd(period.costUsd, locale)}
                      </td>
                      <td
                        className={cn(
                          "h-6 pr-2 pl-4 text-right text-muted-foreground tabular-nums",
                          figureClass(loadingPartial),
                        )}
                      >
                        {formatTokens(period.totalTokens, locale)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const NUMBER = "h-6 ps-4 text-end";
/** Takes the width the numbers leave, and cuts a long name instead of widening the table. */
const NAME = "h-6 w-full max-w-0 ps-2 text-start";

/** One total: the number and what it counts, with the details in a hint. */
function Figure({
  value,
  unit,
  hint,
  large = false,
  loading,
}: {
  readonly value: string;
  readonly unit: string;
  readonly hint?: ReactNode;
  readonly large?: boolean;
  readonly loading: boolean;
}) {
  const className = cn("inline-flex items-baseline gap-1.5 rounded-sm", figureClass(loading));
  const text = (
    <>
      <span
        className={cn(
          "text-foreground tabular-nums",
          large ? "text-xl leading-6 font-bold" : "font-semibold",
        )}
      >
        {value}
      </span>
      <span className="text-muted-foreground">{unit}</span>
    </>
  );
  if (hint === undefined) return <span className={className}>{text}</span>;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          className={cn(
            className,
            "cursor-default outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        />
      }
      label={hint}
      side="bottom"
      align="start"
    >
      {text}
    </SharedTooltipTrigger>
  );
}

function Share({
  share,
  color,
  className,
}: {
  /** Null when it is not known, as for a model without a price. */
  readonly share: number | null;
  readonly color: string;
  readonly className: string;
}) {
  const locale = useLocale();
  return (
    <td className={cn(NUMBER, className)}>
      {share === null ? null : (
        <span className="flex items-center justify-end gap-2">
          <span
            aria-hidden
            className="hidden h-1.75 w-27.5 overflow-hidden rounded-xs bg-foreground/12 @xl/usage-table:block forced-colors:outline"
          >
            <span
              className="block h-full forced-colors:bg-[Highlight]!"
              style={{ width: share > 0 ? `max(2px, ${share * 100}%)` : 0, backgroundColor: color }}
            />
          </span>
          <span className="w-12">{formatPercent(share, undefined, locale)}</span>
        </span>
      )}
    </td>
  );
}

export function ProviderMark({
  provider,
  className,
}: {
  readonly provider: UsageProviderKind;
  readonly className: string;
}) {
  const presentation = PROVIDER_PRESENTATION[provider];
  return (
    <ProviderInstanceIcon
      driverKind={presentation.driverKind}
      displayName={presentation.label}
      iconClassName={className}
    />
  );
}

function figureClass(loading: boolean) {
  return cn("transition-opacity", loading && "opacity-40 delay-150");
}

export function UsageSkeleton() {
  return (
    <div className="flex flex-col">
      <Skeleton className="mb-2 h-6 w-96 max-w-full" />
      <Skeleton className="ms-13 h-28" />
      <Skeleton className="ms-13 mt-1 h-4" />
      <Skeleton className="mt-2.5 h-1.75" />
      <Skeleton className="mt-1 h-4 w-96 max-w-full" />
      <Skeleton shape="card" className="mt-1 h-7 w-28 self-end" />
      <Skeleton className="mt-6 h-44" />
    </div>
  );
}
