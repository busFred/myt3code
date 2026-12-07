import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { connectLinkedEnvironment } from "@t3tools/client-runtime/linked-thread";
import {
  createLinkedEnvironmentAutoAdder,
  withoutRemovedLinkedEnvironment,
  withRemovedLinkedEnvironment,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PeerLinkName } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect } from "react";

import { connectPairingUrl, reachesEnvironment } from "../../connection/onboarding";
import { appAtomRegistry } from "../../state/atom-registry";
import { useServerConfigs } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { buildPairingUrl } from "./pairing";

const quiet = { reportFailure: false, reportDefect: false } as const;

const saveRemoved = (update: (removed: ReadonlyArray<string>) => ReadonlyArray<string>) =>
  runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    {
      transform: (current) => ({
        removedLinkedEnvironments: update(current.removedLinkedEnvironments ?? []),
      }),
    },
    quiet,
  );

/** The user removed `environmentId` from this device, so auto-add leaves it alone. */
export const rememberRemovedEnvironment = (environmentId: EnvironmentId) =>
  saveRemoved((removed) => withRemovedLinkedEnvironment(removed, environmentId));

/** The user added `environmentId` back on purpose. */
export const forgetRemovedEnvironment = (environmentId: EnvironmentId) =>
  saveRemoved((removed) => withoutRemovedLinkedEnvironment(removed, environmentId));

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
        connectPairingUrl,
        {
          pairingUrl: buildPairingUrl(host, pairingCode),
          expectedEnvironmentId: link.environmentId,
        },
        quiet,
      );
      return result._tag === "Success";
    },
  });

const autoAdd = createLinkedEnvironmentAutoAdder(connectLinkedMachine);

const isWanted = (environmentId: EnvironmentId) => {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return false;
  return (
    preferences.value.autoAddLinkedEnvironments !== false &&
    !(preferences.value.removedLinkedEnvironments ?? []).includes(environmentId) &&
    !appAtomRegistry.get(environmentPresentations.presentationsAtom).has(environmentId)
  );
};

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
  const preferences = useAtomValue(mobilePreferencesAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const configs = useServerConfigs();
  if (!AsyncResult.isSuccess(preferences)) return null;
  if (preferences.value.autoAddLinkedEnvironments === false) return null;
  return [...presentations].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" &&
    offersLinkedEnvironments(configs.get(environmentId))
      ? [<AutoAddFrom key={environmentId} environmentId={environmentId} />]
      : [],
  );
}
