import {
  CHATGPT_USAGE_URL,
  collectLimitAccounts,
  collectLimitPools,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, InfoIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { collectExternalUsageLinks } from "@t3tools/shared/usageLimitsCopy";
import { useAtomValue } from "@effect/atom-react";
import { ensureLocalApi } from "../../localApi";
import { useClientSettings } from "../../hooks/useSettings";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { collectLimitGroups } from "../../limitsWindow/limitGroups";
import { LimitsTable } from "../../limitsWindow/LimitsTable";
import { everywhereEntriesAtom } from "../../settingsWindow/everywhere/copyAtoms";

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Usage → Limits: the table of the limits window. Upstream draws pooled bars here. */
export function UsageLimitsPooled({
  presentations,
  now,
  onReset,
}: {
  readonly onReset: () => void;
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const nextReset = Math.min(
    ...pools.flatMap((pool) => pool.windows.map((window) => window.resets[0]?.at ?? Infinity)),
  );
  const resetPassed = useDeadlinePassed(nextReset);
  const expiredPool = pools.some(
    (pool) =>
      pool.windows.length > 0 && pool.windows.every((window) => window.remainingPercent === null),
  );
  const refreshAtReset = useEffectEvent(onReset);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh when an expired pool appears or the next quota boundary passes
  useEffect(() => {
    if (resetPassed || expiredPool) refreshAtReset();
  }, [resetPassed, expiredPool]);
  const groups = collectLimitGroups(
    presentations,
    now,
    (driver) => providerClients.get(driver)?.label ?? String(driver),
    m,
    useAtomValue(everywhereEntriesAtom),
  );
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !groups.some((group) => group.driver === link.driver),
  );
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      {groups.length === 0 && externalLinks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      {groups.length > 0 ? (
        <section>
          <h1 className="px-2 text-base font-semibold">
            {showUsed ? gt`Limits used` : gt`Usage left`}
          </h1>
          <LimitsTable
            groups={groups}
            now={now}
            headingEnd={(group) =>
              externalLinks
                .filter((link) => link.driver === group.driver)
                .map((link) => <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />)
            }
          />
        </section>
      ) : null}
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
    </div>
  );
}
