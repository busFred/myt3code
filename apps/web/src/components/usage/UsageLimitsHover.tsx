import { useAtomValue } from "@effect/atom-react";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import {
  collectExternalUsageLinks,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  limitPoolHeader,
  providersWithLimits,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import {
  collectLimitNotices,
  cursorUsageWindowDetails,
  limitsNotice,
} from "@t3tools/shared/usageLimitsCopy";
import * as Schema from "effect/Schema";
import type * as Atom from "effect/reactivity/Atom";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, GaugeIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { LimitsWindowButton } from "../../limitsWindow/LimitsWindowButton";
import { ensureLocalApi } from "../../localApi";
import { environmentPresentations } from "../../state/presentation";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { PortalContainerContext } from "../ui/portal-container";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { everywhereEntriesAtom } from "../../settingsWindow/everywhere/copyAtoms";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PROVIDER_KEY = "t3code:usage-hover-provider";
const ProviderChoice = Schema.NullOr(Schema.String);

interface HoverWindow {
  readonly key: string;
  readonly label: string;
  readonly used: number | null;
  readonly remaining: number | null;
  readonly resetsAt: string | undefined;
  readonly segments: readonly { key: string; used: number | null; expired: boolean }[];
}

interface HoverProvider {
  readonly key: string;
  readonly label: string;
  readonly accountCount: number;
  readonly driver?: ProviderDriverKind;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly info?: string | undefined;
  readonly email?: string | undefined;
  /** The user gave the account a name, so its address is only a hint. */
  readonly isNamed?: boolean;
  readonly url?: string | undefined;
  readonly notice?: string | null | undefined;
  readonly windows: readonly HoverWindow[];
}

function pooledHoverWindow(window: LimitPoolWindow, label: string): HoverWindow {
  return {
    key: `${window.kind}:${window.id}`,
    label,
    used: window.usedPercent,
    remaining: window.remainingPercent,
    resetsAt: window.resets[0]?.member.window.resetsAt,
    segments: window.columns.map((member) => ({
      key: member.account.key,
      used: member.window?.usedPercent ?? null,
      expired: "expired" in member && member.expired === true,
    })),
  };
}

function quotaHoverWindow(
  window: ServerProviderUsageWindow,
  accountId: string,
  label: string,
  now: number,
): HoverWindow {
  const expired = Date.parse(window.resetsAt ?? "") <= now;
  const clamped = Math.max(0, Math.min(100, window.usedPercent));
  const used = expired ? null : Math.round(clamped);
  return {
    key: `${accountId}:${window.kind}:${window.id}`,
    label,
    used,
    remaining: expired ? null : Math.round(100 - clamped),
    resetsAt: expired ? undefined : window.resetsAt,
    segments: [{ key: window.id, used, expired }],
  };
}

function usageHoverProviders(
  presentations: LimitPresentations,
  now: number,
  messages: ReturnType<typeof useMessages>,
  names: EverywhereSettings,
): readonly HoverProvider[] {
  const accounts = collectLimitAccounts(presentations, names);
  const pools = new Map(collectLimitPools(accounts, now).map((pool) => [pool.driver, pool]));
  const links = collectExternalUsageLinks(presentations);
  const reports = [...presentations.values()].flatMap((presentation) =>
    providersWithLimits(presentation.serverConfig?.providers ?? []).filter((provider) => {
      const limits = provider.usageLimits;
      return (
        limits?.unavailable?.reason !== "unsupported" ||
        limits.unavailable.message ||
        limits.externalUsage
      );
    }),
  );
  const drivers = new Set([
    ...pools.keys(),
    ...links.map((link) => link.driver),
    ...reports.map((report) => report.driver),
  ]);

  return [
    ...[...drivers].map((driver) => {
      const pool = pools.get(driver);
      const driverReports = reports.filter((report) => report.driver === driver);
      const report = driverReports[0];
      const external = links.find((link) => link.driver === driver);
      const single = pool?.accounts.length === 1 ? pool.accounts[0] : undefined;
      const plan = pool?.accounts.length
        ? [...new Set(pool.accounts.map((account) => account.plan).filter(Boolean))].join(" · ")
        : report?.auth.label;
      const label = providerClients.get(driver)?.label ?? report?.displayName ?? driver;
      const header = pool ? limitPoolHeader(pool, label) : { label };
      const info =
        single?.displayName !== header.label
          ? (single?.displayName ?? single?.sourceLabel)
          : single?.sourceLabel;

      return {
        ...header,
        key: driver,
        driver,
        accountCount: pool?.accounts.length ?? external?.accounts.length ?? driverReports.length,
        info: [plan, info].filter(Boolean).join(" · "),
        email: single?.email,
        isNamed: single?.isNamed === true,
        url:
          pool?.accounts.find((account) => account.limits.externalUsage)?.limits.externalUsage
            ?.url ?? external?.url,
        notice:
          external?.message ??
          driverReports
            .map(({ usageLimits }) => usageLimits && limitsNotice(usageLimits, messages))
            .find(Boolean),
        windows: pool
          ? displayLimitWindows(pool).map((window) =>
              pooledHoverWindow(
                window,
                driver === "cursor"
                  ? (cursorUsageWindowDetails(window.id, pool, messages)?.label ?? window.label)
                  : window.label,
              ),
            )
          : [],
      };
    }),
    ...collectHttpQuotaSources(presentations, names).map((source) => {
      const quotaAccounts = source.quotaAccounts ?? [];
      return {
        key: `quota:${source.key}`,
        label: source.label,
        accountCount: quotaAccounts.length,
        notice: source.error,
        windows: quotaAccounts.flatMap((account) =>
          account.windows.map((window) =>
            quotaHoverWindow(
              window,
              account.id,
              quotaAccounts.length > 1 ? `${account.label} · ${window.label}` : window.label,
              now,
            ),
          ),
        ),
      };
    }),
  ];
}

const tightestLimit = (provider: HoverProvider) =>
  Math.max(-1, ...provider.windows.map((window) => window.used ?? -1));

export function UsageLimitsHover({
  trigger,
  presentationsAtom = environmentPresentations.presentationsWithProvidersAtom,
}: {
  trigger: ReactElement;
  presentationsAtom?: Atom.Atom<LimitPresentations>;
}) {
  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null);
  return (
    <PreviewCard>
      <PreviewCardTrigger render={trigger} delay={250} />
      <PreviewCardPopup className="w-80 max-w-full">
        <div ref={setMenuContainer}>
          <PortalContainerContext value={menuContainer ?? undefined}>
            <div className="max-h-(--available-height) overflow-y-auto">
              <UsageLimitsList presentationsAtom={presentationsAtom} />
            </div>
          </PortalContainerContext>
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}

function UsageLimitsList({
  presentationsAtom,
}: {
  presentationsAtom: Atom.Atom<LimitPresentations>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [openedAt] = useState(() => Date.now());
  const now = Math.max(openedAt, Date.parse(`${useNowMinute()}:00Z`));
  const presentations = useAtomValue(presentationsAtom);
  const names = useAtomValue(everywhereEntriesAtom);
  const [choice, setChoice] = useLocalStorage(PROVIDER_KEY, null, ProviderChoice);
  const providers = usageHoverProviders(presentations, now, messages, names);
  const provider =
    providers.find((provider) => provider.key === choice) ??
    providers.reduce<HoverProvider | undefined>(
      (tightest, candidate) =>
        !tightest || tightestLimit(candidate) > tightestLimit(tightest) ? candidate : tightest,
      undefined,
    );

  if (!provider) {
    const notices = collectLimitNotices(presentations, messages, names);
    return (
      <div className="space-y-1 px-3 py-2 text-xs text-muted-foreground">
        {(notices.length ? notices : [gt`No limits reported.`]).map((notice) => (
          <p key={notice}>{notice}</p>
        ))}
      </div>
    );
  }

  return (
    <section className="space-y-2 px-3 py-2" aria-label={gt`Usage limits`}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <div className="min-w-0">
          <Menu modal={false}>
            <MenuTrigger render={<Button size="xs" variant="ghost-muted" className="max-w-full" />}>
              <UsageProviderLabel provider={provider} />
              <ChevronDownIcon aria-hidden className="size-3" />
            </MenuTrigger>
            <MenuPopup align="start" width="content">
              <MenuRadioGroup value={provider.key} onValueChange={setChoice}>
                {providers.map((item) => (
                  <MenuRadioItem key={item.key} value={item.key}>
                    <UsageProviderLabel provider={item} />
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {provider.url ? <ManageUsage url={provider.url} /> : null}
          <LimitsWindowButton />
        </div>
      </div>
      {provider.info ? (
        <SharedTooltipTrigger
          render={<p className="line-clamp-2 text-xs text-muted-foreground" />}
          label={provider.email}
          disabled={!provider.isNamed || !provider.email}
        >
          {provider.info}
        </SharedTooltipTrigger>
      ) : null}
      {provider.email && !provider.isNamed ? (
        <p className="truncate text-xs text-muted-foreground">{provider.email}</p>
      ) : null}
      {provider.notice ? <p className="text-xs text-muted-foreground">{provider.notice}</p> : null}
      {provider.windows.some((window) => (window.used ?? 0) >= 100) ? (
        <p className="text-xs text-warning-foreground">{gt`Usage limit reached`}</p>
      ) : null}
      {provider.windows.map((window) => (
        <UsageWindow key={window.key} window={window} />
      ))}
    </section>
  );
}

function ManageUsage({ url }: { url: string }) {
  const gt = useGT();
  return (
    <Button
      size="micro"
      variant="ghost-muted"
      onClick={() => void ensureLocalApi().shell.openExternal(url)}
    >
      {gt`Manage usage`}
    </Button>
  );
}

function UsageProviderLabel({ provider }: { provider: HoverProvider }) {
  const gt = useGT();
  const count = provider.accountCount;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {provider.driver ? (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={provider.label}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          size="compact"
        />
      ) : (
        <GaugeIcon aria-hidden className="size-3.5" />
      )}
      <span className="truncate">
        {gt`${{ provider: provider.label }} · ${plural(
          { count },
          {
            one: part`${{ count }} account`,
            other: part`${{ count }} accounts`,
          },
        )}`}
      </span>
    </span>
  );
}

function UsageWindow({ window }: { window: HoverWindow }) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const { label, used, remaining, resetsAt } = window;
  const time = resetsAt ? formatDateTimeTimestamp(resetsAt, timestampFormat) : "";
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p className="text-xs font-medium tabular-nums">
        {used === null
          ? gt`${{ label }} · Waiting to refresh`
          : showUsed
            ? gt`${{ label }} · ${{ used }}% used`
            : gt`${{ label }} · ${{ remaining: remaining ?? 100 - used }}% left`}
      </p>
      <div className="flex h-1 gap-px">
        {window.segments.map(({ key, used, expired }) => (
          <span
            key={key}
            role="img"
            aria-label={
              expired
                ? gt`Waiting to refresh`
                : used === null
                  ? gt`Unavailable`
                  : showUsed
                    ? gt`${{ used: Math.round(used) }}% used`
                    : gt`${{ remaining: Math.round(100 - used) }}% left`
            }
            className={cn(
              "flex-1",
              used === null ? "bg-muted-foreground/10" : "bg-muted-foreground/25",
            )}
          >
            {used === null ? null : (
              <span
                className={cn(
                  "block h-full",
                  used >= 95 ? "bg-error" : used >= 80 ? "bg-warning" : "bg-primary",
                )}
                style={{ width: `${showUsed ? Math.min(100, used) : Math.max(0, 100 - used)}%` }}
              />
            )}
          </span>
        ))}
      </div>
      {time ? <p className="text-xs text-muted-foreground">{gt`Resets ${{ time }}`}</p> : null}
    </div>
  );
}
