import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { usageAccessReadsSentence } from "@t3tools/client-runtime/state/usage-access";
import { remainingPercent, usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { useGT, useMessages } from "gt-react";

import { barColor } from "~/components/usage/UsageLimits";
import { PROVIDER_PRESENTATION } from "~/components/usage/usageProviders";
import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { SwitchControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import type { OpenAccount } from "./useAccount";

/** What is left of the account's plan, for the agents T3 Code can read it from. */
export function AccountLimits({
  open: { account, provider, save },
}: {
  readonly open: OpenAccount;
}) {
  const gt = useGT();
  const m = useMessages();
  const { instance, driver, enabled } = account;
  const limits = enabled ? provider?.usageLimits : undefined;
  const windows = limits?.unavailable ? [] : (limits?.windows ?? []);
  const readsUsage = Object.values(PROVIDER_PRESENTATION).some(
    ({ driverKind }) => driverKind === driver,
  );
  if (windows.length === 0 && !readsUsage) return null;
  return (
    <Section title={gt`Limits`}>
      {windows.map((window) => (
        <LimitRow key={window.id} window={window} color={barColor(driver)} />
      ))}
      {readsUsage ? (
        <Row
          name={gt`Read usage`}
          help={usageAccessReadsSentence(driver, m)}
          control={
            <SwitchControl
              checked={instance.usageAccess === "allowed"}
              onChange={(allowed) =>
                void save({ ...instance, usageAccess: allowed ? "allowed" : "denied" })
              }
            />
          }
        />
      ) : null}
    </Section>
  );
}

function LimitRow({
  window,
  color,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly color: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(useNowMinute());
  const { usageLimitsShowUsed: showUsed, timestampFormat } = useClientSettings();
  const percent = usageLimitDisplayPercent(remainingPercent(window), showUsed);
  return (
    <Row
      name={window.label}
      help={
        window.resetsAt
          ? gt`Resets ${{ time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m) }}`
          : undefined
      }
      control={
        <span className="flex items-center gap-2 text-sm whitespace-nowrap tabular-nums">
          <span
            aria-hidden
            className="h-1.5 w-30 overflow-hidden rounded-full bg-foreground/12 forced-colors:outline"
          >
            <span
              className="block h-full rounded-full forced-colors:bg-[Highlight]!"
              style={{ width: `${percent}%`, backgroundColor: color }}
            />
          </span>
          {showUsed ? gt`${{ percent }}% used` : gt`${{ percent }}% left`}
        </span>
      }
    />
  );
}
