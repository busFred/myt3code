import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import {
  antigravityModelFamily,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  collectUnreadLimitAccounts,
  displayLimitWindows,
  limitPoolHeader,
  remainingPercent,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { cursorUsageWindowDetails, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-react";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import type { MessageResolver } from "../i18n/messages";
import type { RenameTarget } from "./renameAccount";

export interface LimitCell {
  readonly key: string;
  readonly label: string;
  /** Null without a value; `reason` then says why. */
  readonly remaining: number | null;
  readonly resetsAt?: string | undefined;
  readonly reason?: string | undefined;
}

export interface LimitLine {
  readonly key: string;
  /** Null for an account known only by its e-mail address. */
  readonly name: string | null;
  /** Tells apart two accounts of the same name. */
  readonly detail?: string | undefined;
  readonly account?: LimitAccount | undefined;
  /** What Rename changes; `named` is the name to start from, `standard` what an empty one gives. */
  readonly rename?:
    | (RenameTarget & { readonly named: string; readonly standard: string })
    | undefined;
  readonly cells: readonly LimitCell[];
}

export interface LimitGroup {
  readonly key: string;
  readonly label: string;
  readonly driver?: ProviderDriverKind | undefined;
  /** The names of its limits, one for each cell of its lines. */
  readonly heads: readonly string[];
  readonly lines: readonly LimitLine[];
}

type Column = readonly [head: string, windows: readonly LimitPoolWindow[]];

const FAMILY_NAMES = {
  gemini: "Gemini",
  claudeAndGpt: msg("Claude and GPT"),
} as const;

/** The usage limits of every account as lines, in the order of Usage → Limits. */
export function collectLimitGroups(
  presentations: LimitPresentations,
  now: number,
  driverLabel: (driver: ProviderDriverKind) => string,
  m: MessageResolver,
  names: EverywhereSettings = {},
): readonly LimitGroup[] {
  const pools = collectLimitPools(collectLimitAccounts(presentations, names), now);
  const unread = collectUnreadLimitAccounts(presentations, names);
  const drivers = new Set([...pools, ...unread].map(({ driver }) => driver));
  const accountGroups = [...drivers].map((driver): LimitGroup => {
    const pool = pools.find((candidate) => candidate.driver === driver);
    const label = driverLabel(driver);
    const missing = unread.filter((account) => account.driver === driver);
    const { heads, lines } = pool ? poolLines(pool, label, m) : { heads: [], lines: [] };
    return {
      key: driver,
      label: pool ? limitPoolHeader(pool, label).label : label,
      driver,
      heads,
      lines: withDetails([
        ...lines,
        ...missing.map((account) => {
          const reason = limitsNotice(account.limits, m) ?? undefined;
          return {
            key: account.key,
            name: accountName(account, label),
            account,
            rename: renameOf(account, label),
            cells: (heads.length === 0 ? [""] : heads).map((head, index) => ({
              key: String(index),
              label: head,
              remaining: null,
              reason,
            })),
          };
        }),
      ]),
    };
  });
  return [...accountGroups, ...sourceGroups(presentations, now, m, names)];
}

/** Null for one without a name of its own: its address says more than the agent's name again. */
const accountName = (account: LimitAccount, driverLabel: string) =>
  !account.isNamed && account.email ? null : (account.displayName ?? driverLabel);

const renameOf = (account: LimitAccount, driverLabel: string) =>
  account.naming && {
    ...account.naming,
    driver: account.driver,
    named: account.isNamed ? (account.displayName ?? "") : "",
    standard: account.email ?? account.hubName ?? driverLabel,
  };

function withDetails(lines: readonly LimitLine[]): readonly LimitLine[] {
  const counts = new Map<string | null, number>();
  for (const { name } of lines) counts.set(name, (counts.get(name) ?? 0) + 1);
  return lines.map((line) =>
    line.name !== null && counts.get(line.name)! > 1
      ? {
          ...line,
          detail: line.account?.environments[0]?.label ?? line.account?.sourceLabel ?? undefined,
        }
      : line,
  );
}

function poolLines(pool: LimitPool, driverLabel: string, m: MessageResolver) {
  const windows = displayLimitWindows(pool);
  const label = (window: LimitPoolWindow) =>
    (pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m)?.label : null) ??
    window.label;
  const families = [
    ...new Set(pool.driver === "antigravity" ? windows.map(antigravityModelFamily) : []),
  ];
  if (families.length < 2) {
    const columns = windows.map((window): Column => [label(window), [window]]);
    return {
      heads: columns.map(([head]) => head),
      lines: pool.accounts.map((account) => ({
        key: account.key,
        name: accountName(account, driverLabel),
        account,
        rename: renameOf(account, driverLabel),
        cells: columns.map((column) => cell(account, column, m)),
      })),
    };
  }
  // One Google login has the same limits for each family of models, so a family gets a line.
  const kinds = [...new Set(windows.map(({ kind }) => kind))];
  const heads = kinds.map((kind) =>
    kind === "session"
      ? m(msg("Session"))
      : kind === "weekly"
        ? m(msg("Weekly"))
        : label(windows.find((window) => window.kind === kind)!),
  );
  return {
    heads,
    lines: pool.accounts.flatMap((account) =>
      families.map((family): LimitLine => {
        const own = windows.filter((window) => antigravityModelFamily(window) === family);
        const familyName = family === null ? null : m(FAMILY_NAMES[family]);
        const name = accountName(account, driverLabel);
        return {
          key: `${account.key}:${family}`,
          name:
            familyName === null
              ? name
              : pool.accounts.length === 1
                ? familyName
                : name === null
                  ? null
                  : `${name} · ${familyName}`,
          ...(name === null && familyName !== null ? { detail: familyName } : {}),
          account,
          rename: renameOf(account, driverLabel),
          cells: kinds.map((kind, index) =>
            cell(account, [heads[index]!, own.filter((window) => window.kind === kind)], m),
          ),
        };
      }),
    ),
  };
}

function cell(account: LimitAccount, [head, windows]: Column, m: MessageResolver): LimitCell {
  const columns = windows.flatMap((window) =>
    window.columns.filter((column) => column.account.key === account.key),
  );
  const base = { key: windows[0] ? `${windows[0].kind}:${windows[0].id}` : head, label: head };
  const read = columns.find((column) => column.window !== null);
  if (read?.window) return { ...base, ...value(read.window) };
  const waiting = columns.some((column) => "expired" in column && column.expired === true);
  return {
    ...base,
    remaining: null,
    reason: waiting
      ? m(msg("Waiting to refresh"))
      : account.limits.zeroSpendCap && windows[0]?.kind === "monthly"
        ? m(msg("$0 cap"))
        : m(msg("Not reported for this account")),
  };
}

const value = (window: ServerProviderUsageWindow) => ({
  remaining: remainingPercent(window),
  resetsAt: window.resetsAt,
});

/** Usage sources other than an agent's own login, and those that could not be read. */
function sourceGroups(
  presentations: LimitPresentations,
  now: number,
  m: MessageResolver,
  names: EverywhereSettings,
): readonly LimitGroup[] {
  const groups = collectHttpQuotaSources(presentations, names).map((source): LimitGroup => {
    const accounts = source.quotaAccounts ?? [];
    const labels = new Map(
      accounts.flatMap(({ windows }) =>
        windows.map((window) => [`${window.kind}:${window.id}`, window.label] as const),
      ),
    );
    return {
      key: `source:${source.key}`,
      label: source.label,
      heads: [...labels.values()],
      lines: accounts.map((account) => ({
        key: account.id,
        name: account.label,
        rename: {
          identities: account.identities,
          ownName: account.ownName,
          instances: account.instances,
          named: account.label === account.sourceName ? "" : account.label,
          standard: account.sourceName,
        },
        cells: [...labels].map(([key, label]) => {
          const window = account.windows.find((window) => `${window.kind}:${window.id}` === key);
          if (window && !(Date.parse(window.resetsAt ?? "") <= now)) {
            return { key, label, ...value(window) };
          }
          return {
            key,
            label,
            remaining: null,
            reason: window ? m(msg("Waiting to refresh")) : m(msg("Not reported for this account")),
          };
        }),
      })),
    };
  });
  const failed = new Map<string, LimitGroup>();
  for (const presentation of presentations.values()) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.accounts.length > 0 || source.quotaAccounts?.length) continue;
      const name = presentation.entry.target.label;
      const key = `${name}:${source.id}`;
      failed.set(key, {
        key: `failed:${key}`,
        label: source.label,
        heads: [],
        lines: [
          {
            key,
            name,
            cells: [
              {
                key: "",
                label: "",
                remaining: null,
                reason: source.error ?? m(msg("No accounts reported.")),
              },
            ],
          },
        ],
      });
    }
  }
  return [...groups, ...failed.values()];
}
