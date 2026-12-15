import { useAtomValue } from "@effect/atom-react";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { collectExternalUsageLinks, collectLimitNotices } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import type { ReactElement } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { environmentPresentations } from "../../state/presentation";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";

export function UsageLimitsHover({ trigger }: { trigger: ReactElement }) {
  return (
    <PreviewCard>
      <PreviewCardTrigger render={trigger} delay={250} />
      <PreviewCardPopup className="max-h-(--available-height) w-80 max-w-full overflow-y-auto">
        <UsageLimitsList />
      </PreviewCardPopup>
    </PreviewCard>
  );
}

function UsageLimitsList() {
  const gt = useGT();
  const messages = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const accounts = collectLimitAccounts(presentations);
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations, messages);
  const externalLinks = collectExternalUsageLinks(presentations, messages);
  const accountUrls = new Set(accounts.map((account) => account.limits.externalUsage?.url));
  const otherLinks = externalLinks.filter((link) => !accountUrls.has(link.url));

  return (
    <div className="divide-y divide-border" aria-label={gt`Usage limits`}>
      {accounts.map((account) => {
        const provider = providerClients.get(account.driver)?.label ?? account.driver;
        return (
          <UsageLimitsGroup
            key={account.key}
            name={account.plan ? `${provider} · ${account.plan}` : provider}
            url={account.limits.externalUsage?.url}
            info={
              account.displayName !== provider
                ? (account.displayName ?? account.sourceLabel)
                : account.sourceLabel
            }
            email={account.email}
            windows={account.limits.windows}
          />
        );
      })}
      {quotaSources.flatMap(
        (source) =>
          source.quotaAccounts?.map((account) => (
            <UsageLimitsGroup
              key={`${source.key}:${account.id}`}
              name={account.label}
              info={source.label}
              windows={account.windows}
            />
          )) ?? [],
      )}
      {otherLinks.map((link) => (
        <UsageLimitsGroup
          key={`${link.driver}:${link.url}`}
          name={link.label}
          url={link.url}
          info={link.message}
        />
      ))}
      {notices.length > 0 ? (
        <div className="space-y-1 px-3 py-2 text-xs text-muted-foreground">
          {notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </div>
      ) : null}
      {accounts.length === 0 &&
      quotaSources.length === 0 &&
      otherLinks.length === 0 &&
      notices.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{gt`No limits reported.`}</p>
      ) : null}
    </div>
  );
}

function UsageLimitsGroup({
  name,
  url,
  info,
  email,
  windows = [],
}: {
  name: string;
  url?: string | undefined;
  info?: string | null | undefined;
  email?: string | undefined;
  windows?: readonly ServerProviderUsageWindow[];
}) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (
    <section className="space-y-2 px-3 py-2">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <h2 className="min-w-0 text-sm font-medium">{name}</h2>
        {url ? (
          <Button
            size="micro"
            variant="ghost-muted"
            onClick={() => void ensureLocalApi().shell.openExternal(url)}
          >
            {gt`Manage usage`}
          </Button>
        ) : null}
      </div>
      {info ? <p className="text-xs text-muted-foreground">{info}</p> : null}
      {email ? (
        <RedactedSensitiveText
          value={email}
          ariaLabel={gt`Toggle account email visibility`}
          revealTooltip={gt`Click to reveal email`}
          hideTooltip={gt`Click to hide email`}
        />
      ) : null}
      {windows.some((window) => window.usedPercent >= 100) ? (
        <p className="text-xs text-warning-foreground">{gt`Usage limit reached`}</p>
      ) : null}
      {windows.map((window) => {
        const used = usageLimitDisplayPercent(remainingPercent(window), true);
        const time = window.resetsAt
          ? formatDateTimeTimestamp(window.resetsAt, timestampFormat)
          : "";
        const usage = gt`${{ used }}% used`;
        return (
          <div key={window.id} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
              <span>{window.label}</span>
              {time ? <span className="text-end">{gt`Resets ${{ time }}`}</span> : null}
            </div>
            <p className="text-base leading-5 font-semibold tabular-nums">{usage}</p>
            <div className="h-[3px] bg-muted-foreground/25" aria-hidden>
              <div
                className={cn(
                  "h-full",
                  used >= 95 ? "bg-error" : used >= 80 ? "bg-warning" : "bg-primary",
                )}
                style={{ width: `${used}%` }}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}
