import { useAtomValue } from "@effect/atom-react";
import { connectLinkedEnvironment } from "@t3tools/client-runtime/linked-thread";
import {
  createLinkedEnvironmentAutoAdder,
  RemovedLinkedEnvironments,
  withoutRemovedLinkedEnvironment,
  withRemovedLinkedEnvironment,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PeerLinkName } from "@t3tools/contracts";
import { useEffect } from "react";

import { connectPairing, reachesEnvironment } from "../connection/onboarding";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import {
  getClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "../state/environments";
import { peerLinkEnvironment, usePeerLinkHosts } from "../state/peerLinks";
import { useEnvironmentQuery } from "../state/query";

const REMOVED_KEY = "t3code:removed-linked-environments";
const quiet = { reportFailure: false, reportDefect: false } as const;

const readRemoved = () => readLocalStorageValue(REMOVED_KEY, [], RemovedLinkedEnvironments);

/** The user removed `environmentId` from this device, so auto-add leaves it alone. */
export function rememberRemovedEnvironment(environmentId: EnvironmentId) {
  writeLocalStorageValue(
    REMOVED_KEY,
    (removed) => withRemovedLinkedEnvironment(removed, environmentId),
    [],
    RemovedLinkedEnvironments,
  );
}

/** The user added `environmentId` back on purpose. */
export function forgetRemovedEnvironment(environmentId: EnvironmentId) {
  writeLocalStorageValue(
    REMOVED_KEY,
    (removed) => withoutRemovedLinkedEnvironment(removed, environmentId),
    [],
    RemovedLinkedEnvironments,
  );
}

/** Pairs this device with `link`'s machine in one step, through `viaEnvironmentId`'s full-access link. */
export const connectLinkedMachine = (viaEnvironmentId: EnvironmentId, link: PeerLinkName) =>
  connectLinkedEnvironment({
    label: link.label,
    requestPairing: async () => {
      const result = await runAtomCommand(
        appAtomRegistry,
        peerLinkEnvironment.pairClient,
        { environmentId: viaEnvironmentId, input: { environmentId: link.environmentId } },
        quiet,
      );
      return result._tag === "Success" ? result.value : null;
    },
    reaches: async (host) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        reachesEnvironment,
        { host, environmentId: link.environmentId },
        quiet,
      );
      return result._tag === "Success" && result.value;
    },
    pair: async ({ host, pairingCode }) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        connectPairing,
        { host, pairingCode, expectedEnvironmentId: link.environmentId },
        quiet,
      );
      return result._tag === "Success";
    },
  });

const autoAdd = createLinkedEnvironmentAutoAdder(connectLinkedMachine);

const isWanted = (environmentId: EnvironmentId) =>
  getClientSettings().autoAddLinkedEnvironments &&
  readEnvironment(environmentId) === null &&
  !readRemoved().includes(environmentId);

function AutoAddFrom({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const mayPair = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(environmentId));
  const names = useEnvironmentQuery(
    mayPair ? peerLinkEnvironment.names({ environmentId, input: {} }) : null,
  );
  const links = names.data?.links;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs this device with machines on other hosts as links appear
  useEffect(() => {
    if (links === undefined) return;
    void autoAdd({ viaEnvironmentId: environmentId, links, isWanted });
  }, [environmentId, links]);
  return null;
}

/** Adds the machines this device's environments link to with full access, while the setting is on. */
export function LinkedEnvironmentAutoAdd() {
  const enabled = useClientSettings((settings) => settings.autoAddLinkedEnvironments);
  const hydrated = useClientSettingsHydrated();
  const hosts = usePeerLinkHosts();
  if (!hydrated || !enabled) return null;
  return hosts.map((host) => (
    <AutoAddFrom key={host.environmentId} environmentId={host.environmentId} />
  ));
}
