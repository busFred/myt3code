import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { connectLinkedEnvironment } from "@t3tools/client-runtime/linked-thread";
import {
  autoAddedVia,
  createLinkedEnvironmentAutoAdder,
  withoutRemovedLinkedEnvironment,
  withRemovedLinkedEnvironment,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkName } from "@t3tools/contracts/peerLink";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect } from "react";

import { environmentCatalog } from "../../connection/catalog";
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
export const connectLinkedMachine = (
  viaEnvironmentId: EnvironmentId,
  link: PeerLinkName,
  autoAdd = false,
) =>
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
          refuseRedirects: true,
          ...(autoAdd ? { autoAddedVia: viaEnvironmentId } : {}),
        },
        quiet,
      );
      return result._tag === "Success";
    },
  });

const readEntries = () => appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries;

const autoAdd = createLinkedEnvironmentAutoAdder(
  (via, link) => connectLinkedMachine(via, link, true),
  (viaEnvironmentId, environmentId) =>
    runAtomCommand(
      appAtomRegistry,
      environmentCatalog.removeAutoAdded,
      { viaEnvironmentId, environmentId },
      quiet,
    ),
);

const isWanted = (environmentId: EnvironmentId) => {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return false;
  return (
    preferences.value.autoAddLinkedEnvironments !== false &&
    !(preferences.value.removedLinkedEnvironments ?? []).includes(environmentId) &&
    !readEntries().has(environmentId)
  );
};

function AutoAddFrom({
  environmentId,
  enabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
}) {
  const mayPair = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(environmentId));
  const names = useEnvironmentQuery(
    mayPair ? peerLinkEnvironment.names({ environmentId, input: {} }) : null,
  );
  const settled = names.successResult;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs this device with machines on other hosts as links appear
  useEffect(() => {
    if (settled === null) return;
    void autoAdd({
      viaEnvironmentId: environmentId,
      links: settled.value.links,
      isWanted: (target) => enabled && isWanted(target),
      readEntries,
    });
  }, [environmentId, settled, enabled]);
  return null;
}

/** Adds the machines this device's environments link to with full access, while the setting is on. */
export function LinkedEnvironmentAutoAdd() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const configs = useServerConfigs();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines added through an environment that left the app follow it away
  useEffect(() => {
    void autoAdd.removeOrphaned(
      () => new Map([...presentations].map(([id, { entry }]) => [id, entry])),
    );
  }, [presentations]);
  if (!AsyncResult.isSuccess(preferences)) return null;
  const enabled = preferences.value.autoAddLinkedEnvironments !== false;
  return [...presentations].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" &&
    offersLinkedEnvironments(configs.get(environmentId)) &&
    (enabled ||
      [...presentations.values()].some((item) => autoAddedVia(item.entry) === environmentId))
      ? [<AutoAddFrom key={environmentId} environmentId={environmentId} enabled={enabled} />]
      : [],
  );
}
