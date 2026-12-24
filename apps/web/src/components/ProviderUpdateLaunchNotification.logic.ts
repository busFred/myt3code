import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { mSource, msg, plural, part } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { reuseProvidersIgnoringCheckedAt } from "../state/serverProviders.logic";

export type ProviderUpdateCandidate = ServerProvider & {
  readonly versionAdvisory: NonNullable<ServerProvider["versionAdvisory"]> & {
    readonly status: "behind_latest";
    readonly latestVersion: string;
  };
};

export type ProviderSettingsUpdateCandidate = ServerProvider & {
  readonly versionAdvisory: NonNullable<ServerProvider["versionAdvisory"]> & {
    readonly canUpdate: true;
  };
};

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

function chooseRepresentativeProvider(
  current: ServerProvider | undefined,
  candidate: ServerProvider,
): ServerProvider {
  if (!current) {
    return candidate;
  }
  const defaultInstanceId = defaultInstanceIdForDriver(candidate.driver);
  if (candidate.instanceId === defaultInstanceId) {
    return candidate;
  }
  if (current.instanceId === defaultInstanceId) {
    return current;
  }
  return candidate.checkedAt.localeCompare(current.checkedAt) >= 0 ? candidate : current;
}

// Each ACP Registry instance is a different agent with its own install, so it updates on its own.
const updateGroupKey = (provider: Pick<ServerProvider, "driver" | "instanceId">): string =>
  provider.driver === "acpRegistry" ? `${provider.driver}:${provider.instanceId}` : provider.driver;

/** ACP Registry instances are different agents, so each goes by its own name. */
export function providerUpdateName(
  provider: Pick<ServerProvider, "driver"> & { readonly displayName?: string | undefined },
): string {
  const driverName = PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
  return provider.driver === "acpRegistry" ? (provider.displayName ?? driverName) : driverName;
}

function dedupeProvidersByDriver<T extends ServerProvider>(providers: ReadonlyArray<T>): T[] {
  const latestProviderByGroup = new Map<string, T>();

  for (const provider of providers) {
    const key = updateGroupKey(provider);
    latestProviderByGroup.set(
      key,
      chooseRepresentativeProvider(latestProviderByGroup.get(key), provider) as T,
    );
  }

  return [...latestProviderByGroup.values()];
}

// Only OpenCode reports an installed CLI apart from a running external server.
export function getProviderRestartNotice(
  provider: Pick<ServerProvider, "version" | "installedVersion" | "updateState">,
): string | null {
  return provider.updateState?.status === "succeeded" &&
    provider.installedVersion != null &&
    provider.version != null &&
    provider.installedVersion !== provider.version
    ? provider.updateState.message
    : null;
}

function getProviderUpdatedDescription(providerCount: number, resolve: MessageResolver): string {
  return providerCount === 1
    ? resolve(msg("New sessions will use the updated provider."))
    : resolve(msg("New sessions will use the updated providers."));
}

export function isProviderUpdateCandidate(
  provider: ServerProvider,
): provider is ProviderUpdateCandidate {
  return (
    provider.enabled &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.latestVersion !== null
  );
}

export function isProviderUpdateActive(provider: Pick<ServerProvider, "updateState">): boolean {
  return provider.updateState?.status === "queued" || provider.updateState?.status === "running";
}

function collectProviderUpdateCandidates(
  providers: ReadonlyArray<ServerProvider>,
): ProviderUpdateCandidate[] {
  return dedupeProvidersByDriver(providers.filter(isProviderUpdateCandidate));
}

export function isProviderSettingsUpdateCandidate(
  provider: ServerProvider,
): provider is ProviderSettingsUpdateCandidate {
  return (
    provider.enabled &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate === true
  );
}

function hasOneClickUpdateProviderCandidate(
  candidate: ProviderUpdateCandidate,
  providers: ReadonlyArray<ServerProvider>,
): boolean {
  if (candidate.versionAdvisory.canUpdate !== true) {
    return false;
  }

  const driverProviders = providers.filter(
    (provider) => updateGroupKey(provider) === updateGroupKey(candidate),
  );
  if (driverProviders.length === 0) {
    return false;
  }

  // A null command is an installer T3 Code runs itself, such as a managed runtime.
  const updateCommands = new Set<string | null>();
  for (const provider of driverProviders) {
    if (!isProviderUpdateCandidate(provider)) {
      continue;
    }
    const advisory = provider.versionAdvisory;
    if (!advisory || advisory.canUpdate !== true) {
      return false;
    }
    updateCommands.add(advisory.updateCommand);
  }

  return updateCommands.size === 1;
}

export function canOneClickUpdateProviderCandidate(
  candidate: ProviderUpdateCandidate,
  providers: ReadonlyArray<ServerProvider>,
): boolean {
  return (
    !isProviderUpdateActive(candidate) && hasOneClickUpdateProviderCandidate(candidate, providers)
  );
}

/** Picks targets from fresh check times, then keeps `previous` while only check times change. */
export function reuseProviderUpdateCandidates(
  previous: ReadonlyArray<ProviderUpdateCandidate> | null,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderUpdateCandidate> {
  const candidates = collectProviderUpdateCandidates(providers).filter((candidate) =>
    canOneClickUpdateProviderCandidate(candidate, providers),
  );
  return reuseProvidersIgnoringCheckedAt(previous, candidates);
}

export interface ProviderUpdateRun {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly displayName?: string | undefined;
  readonly result: AtomCommandResult<
    { readonly providers: ReadonlyArray<ServerProvider> },
    unknown
  >;
}

export type ProviderUpdateRunOutcome =
  | { readonly status: "interrupted" }
  | {
      readonly status: "updated";
      readonly driver: ProviderDriverKind;
      readonly message: string | null;
    }
  | { readonly status: "failed"; readonly line: string };

export function getProviderUpdateRunOutcome(
  run: ProviderUpdateRun,
  resolve: MessageResolver = mSource,
): ProviderUpdateRunOutcome {
  if (isAtomCommandInterrupted(run.result)) return { status: "interrupted" };
  const label = `${run.machineLabel} · ${providerUpdateName(run)}`;
  if (run.result._tag === "Failure") {
    const error = squashAtomCommandFailure(run.result);
    return {
      status: "failed",
      line: `${label}: ${thrownErrorMessage(error, resolve) ?? resolve(msg("Provider update failed."))}`,
    };
  }
  const provider = run.result.value.providers.find(
    (candidate) => candidate.instanceId === run.instanceId,
  );
  const updateState = provider?.updateState;
  const restartNotice = provider ? getProviderRestartNotice(provider) : null;
  return updateState?.status === "succeeded"
    ? {
        status: "updated",
        driver: run.driver,
        message: restartNotice ? `${label}: ${restartNotice}` : null,
      }
    : {
        status: "failed",
        line: `${label}: ${updateState?.message ?? resolve(msg("Provider update did not finish."))}`,
      };
}

export function countUpdatedProviders(outcomes: ReadonlyArray<ProviderUpdateRunOutcome>) {
  return new Set(
    outcomes.flatMap((outcome) => (outcome.status === "updated" ? [outcome.driver] : [])),
  ).size;
}

export function getProviderUpdateRunToastView(
  runs: ReadonlyArray<ProviderUpdateRun>,
  resolve: MessageResolver = mSource,
): {
  readonly type: "success" | "error";
  readonly title: string;
  readonly description: string;
} | null {
  const settled = runs
    .map((run) => getProviderUpdateRunOutcome(run, resolve))
    .filter((outcome) => outcome.status !== "interrupted");
  if (settled.length === 0) {
    return null;
  }
  const failureLines = settled.flatMap((outcome) =>
    outcome.status === "failed" ? [outcome.line] : [],
  );
  const successMessages = [
    ...new Set(
      settled.flatMap((outcome) =>
        outcome.status === "updated" && outcome.message ? [outcome.message] : [],
      ),
    ),
  ];
  if (failureLines.length === 0) {
    const count = countUpdatedProviders(settled);
    return {
      type: "success",
      title:
        count === 1
          ? resolve(msg("Provider updated"))
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`${{ count }} providers updated`,
                  other: part`${{ count }} providers updated`,
                },
              )}`,
            ),
      description: successMessages.join("\n") || getProviderUpdatedDescription(count, resolve),
    };
  }
  return {
    type: "error",
    title:
      failureLines.length < settled.length
        ? resolve(
            msg`${plural(
              { total: settled.length },
              {
                one: part`${{ failed: failureLines.length }} of ${{ total: settled.length }} provider updates failed`,
                other: part`${{ failed: failureLines.length }} of ${{ total: settled.length }} provider updates failed`,
              },
            )}`,
          )
        : settled.length === 1
          ? resolve(msg("Provider update failed"))
          : resolve(msg("Provider updates failed")),
    description: [...failureLines, ...successMessages].join("\n"),
  };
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
