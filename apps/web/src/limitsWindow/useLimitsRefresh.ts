import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useState } from "react";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const REFRESHED_KEY = "t3code:limits-window-refreshed";
const RefreshedAt = Schema.Record(Schema.String, Schema.Finite);
/** The pause between two automatic reads of a machine, as in `refreshUsageLimits`. */
const AUTOMATIC_PAUSE_MS = 5 * 60_000;

const readRefreshedAt = () => readLocalStorageValue(REFRESHED_KEY, {}, RefreshedAt);

function resetTimes(presentation: ReturnType<LimitPresentations["get"]>): readonly number[] {
  const config = presentation?.serverConfig;
  return [
    ...(config?.providers ?? []).flatMap(({ usageLimits }) => usageLimits?.windows ?? []),
    ...(config?.usageLimitSources ?? []).flatMap((source) => [
      ...source.accounts.flatMap(({ usageLimits }) => usageLimits.windows),
      ...(source.quotaAccounts ?? []).flatMap(({ windows }) => windows),
    ]),
  ].map(({ resetsAt }) => Date.parse(resetsAt ?? ""));
}

/**
 * Reads the limits again as the Usage page does: when a machine connects and when a limit was
 * reset, once someone sees the window. The time of the last read outlives the window, so opening it often asks no more often.
 */
export function useLimitsRefresh(presentations: LimitPresentations, now: number, shown: boolean) {
  const connections = useAtomValue(environmentPresentations.presentationsAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const connected = [...connections]
    .filter(
      ([, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig !== null,
    )
    .map(([environmentId]) => environmentId);

  const read = (environmentIds: readonly EnvironmentId[], automatic: boolean) => {
    if (environmentIds.length === 0) return Promise.resolve();
    const at = Date.now();
    writeLocalStorageValue(
      REFRESHED_KEY,
      (previous) => ({
        ...previous,
        ...Object.fromEntries(environmentIds.map((environmentId) => [environmentId, at])),
      }),
      {},
      RefreshedAt,
    );
    return Promise.allSettled(
      environmentIds.map((environmentId) =>
        refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: !automatic } }),
          automatic,
        ),
      ),
    );
  };

  const refreshDue = useEffectEvent((time: number, justConnected: boolean) => {
    const refreshedAt = readRefreshedAt();
    const due = connected.filter((environmentId) => {
      const last = refreshedAt[environmentId] ?? 0;
      if (time - last < AUTOMATIC_PAUSE_MS) return false;
      return (
        justConnected ||
        resetTimes(presentations.get(environmentId)).some((reset) => reset > last && reset <= time)
      );
    });
    void read(due, true);
  });
  const connectedKey = environmentIdsKey(connected);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the servers for new limits when the set of connected machines changes
  useEffect(() => {
    if (shown && connectedKey) refreshDue(Date.now(), true);
  }, [shown, connectedKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the servers for new limits once after each reset, checked every minute
  useEffect(() => {
    if (shown) refreshDue(now, false);
  }, [shown, now]);

  return {
    connected: connected.length > 0,
    refreshing,
    refresh: () => {
      if (refreshing) return;
      setRefreshing(true);
      void read(connected, false).then(() => setRefreshing(false));
    },
  };
}
