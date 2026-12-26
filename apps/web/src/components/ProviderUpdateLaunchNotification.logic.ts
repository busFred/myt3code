import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type ProviderUpdateCandidate,
  updateGroupKey,
  providerUpdateName,
  dedupeProvidersByDriver,
  providerUpdateTargets,
} from "@t3tools/client-runtime/provider-update-all";
import {
  getProviderRestartNotice,
  isProviderUpdateActive,
} from "@t3tools/client-runtime/provider-update";
import { reuseProvidersIgnoringCheckedAt } from "../state/serverProviders.logic";

export interface ProviderUpdateRow {
  readonly key: string;
  readonly name: string;
  readonly status: "running" | "waiting" | "done" | "failed" | "unchanged";
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
  /** Why it failed, or what is left to do. */
  readonly detail: string | null;
  /** Names a finished result, to dismiss it; null while the update is not finished. */
  readonly dismissKey: string | null;
}

/** Picks targets from fresh check times, then keeps `previous` while only check times change. */
export function reuseProviderUpdateCandidates(
  previous: ReadonlyArray<ProviderUpdateCandidate> | null,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderUpdateCandidate> {
  return reuseProvidersIgnoringCheckedAt(previous, providerUpdateTargets(providers));
}

function getUpdateFinishedAt(provider: ServerProvider): string | null {
  return provider.updateState?.finishedAt ?? null;
}

function isRecentTerminalProvider(
  provider: ServerProvider,
  visibleAfterIso: string | undefined,
): boolean {
  const status = provider.updateState?.status;
  if (status !== "failed" && status !== "unchanged" && status !== "succeeded") {
    return false;
  }
  if (visibleAfterIso === undefined) {
    return true;
  }
  const finishedAt = getUpdateFinishedAt(provider);
  return finishedAt !== null && finishedAt >= visibleAfterIso;
}

function terminalUpdateKey(provider: ServerProvider): string {
  return `${provider.updateState?.status}:${updateGroupKey(provider)}:${provider.updateState?.finishedAt ?? "pending"}:${provider.updateState?.message ?? ""}`;
}

/** Use each update group's latest finished instance so an older default-instance result cannot hide it. */
function latestTerminalProvidersByGroup(providers: ReadonlyArray<ServerProvider>) {
  const latestProviderByGroup = new Map<string, ServerProvider>();

  for (const provider of providers) {
    const key = updateGroupKey(provider);
    const current = latestProviderByGroup.get(key);
    if (!current || (getUpdateFinishedAt(provider) ?? "") >= (getUpdateFinishedAt(current) ?? "")) {
      latestProviderByGroup.set(key, provider);
    }
  }

  return [...latestProviderByGroup.values()];
}

const UPDATE_ROW_STATUS = {
  queued: "waiting",
  running: "running",
  succeeded: "done",
  failed: "failed",
  unchanged: "unchanged",
} as const;

/**
 * This machine's agent updates for the update button: those going on, and those that finished
 * after `visibleAfterIso` and were not dismissed, in the order they started.
 */
export function getProviderUpdateRows(
  providers: ReadonlyArray<ServerProvider>,
  options: { readonly visibleAfterIso?: string; readonly dismissedKeys?: ReadonlySet<string> } = {},
): ProviderUpdateRow[] {
  // Filter active instances before deduplicating drivers because update state is per instance.
  const active = dedupeProvidersByDriver(providers.filter(isProviderUpdateActive));
  const activeKeys = new Set(active.map(updateGroupKey));
  const finished = latestTerminalProvidersByGroup(
    providers.filter((provider) => isRecentTerminalProvider(provider, options.visibleAfterIso)),
  ).filter(
    (provider) =>
      !activeKeys.has(updateGroupKey(provider)) &&
      !options.dismissedKeys?.has(terminalUpdateKey(provider)),
  );
  return [...active, ...finished]
    .toSorted((a, b) => {
      const [first, second] = [a.updateState?.startedAt, b.updateState?.startedAt];
      // Waiting ones have not started, and come last.
      if (!first || !second) return Number(!first) - Number(!second);
      return first.localeCompare(second);
    })
    .flatMap((provider) => {
      const state = provider.updateState;
      if (!state || state.status === "idle") return [];
      const status = UPDATE_ROW_STATUS[state.status];
      return {
        key: updateGroupKey(provider),
        name: providerUpdateName(provider),
        status,
        fromVersion: provider.installedVersion ?? provider.version,
        toVersion: provider.versionAdvisory?.latestVersion ?? null,
        detail: status === "failed" ? state.message : getProviderRestartNotice(provider),
        dismissKey: activeKeys.has(updateGroupKey(provider)) ? null : terminalUpdateKey(provider),
      };
    });
}
