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
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import {
  connectExpectedPairingUrl,
  environmentCatalog,
  environmentPresentations,
  reachesEnvironment,
} from "../../state/environments.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { buildPairingUrl } from "../settings/pairing.ts";

const quiet = { reportFailure: false, reportDefect: false } as const;
const NO_LINKS = Atom.make(AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>());

/** The user removed `environmentId` from this device, so auto-add leaves it alone. */
export const rememberRemovedEnvironment = (environmentId: EnvironmentId) =>
  savePreferences({
    removedLinkedEnvironments: withRemovedLinkedEnvironment(
      readPreferences().removedLinkedEnvironments,
      environmentId,
    ),
  });

/** The user added `environmentId` back on purpose, or its removal failed. */
export const forgetRemovedEnvironment = (environmentId: EnvironmentId) =>
  savePreferences({
    removedLinkedEnvironments: withoutRemovedLinkedEnvironment(
      readPreferences().removedLinkedEnvironments,
      environmentId,
    ),
  });

const readEntries = () => appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries;

const autoAdd = createLinkedEnvironmentAutoAdder(
  (viaEnvironmentId, link) =>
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
          connectExpectedPairingUrl,
          {
            pairingUrl: buildPairingUrl(host, pairingCode),
            expectedEnvironmentId: link.environmentId,
            refuseRedirects: true,
            autoAddedVia: viaEnvironmentId,
          },
          quiet,
        );
        return result._tag === "Success";
      },
    }),
  (viaEnvironmentId, environmentId) =>
    runAtomCommand(
      appAtomRegistry,
      environmentCatalog.removeAutoAdded,
      { viaEnvironmentId, environmentId },
      quiet,
    ),
);

const isWanted = (environmentId: EnvironmentId) => {
  const preferences = readPreferences();
  return (
    appAtomRegistry.get(preferencesLoadedAtom) &&
    preferences.autoAddLinkedEnvironments &&
    !preferences.removedLinkedEnvironments.includes(environmentId) &&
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
  const names = useAtomValue(
    mayPair ? peerLinkEnvironment.names({ environmentId, input: {} }) : NO_LINKS,
  );
  const settled = AsyncResult.isSuccess(names) && !names.waiting ? names : undefined;
  useEffect(() => {
    if (settled === undefined) return;
    void autoAdd({
      viaEnvironmentId: environmentId,
      links: settled.value.links,
      isWanted: (target) => enabled && isWanted(target),
      readEntries,
    });
  }, [environmentId, settled, enabled]);
  return null;
}

/** apps/mobile's LinkedEnvironmentAutoAdd: adds machines linked with full access, while on. */
export function LinkedEnvironmentAutoAdd() {
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  useEffect(() => {
    void autoAdd.removeOrphaned(
      () => new Map([...presentations].map(([id, { entry }]) => [id, entry])),
    );
  }, [presentations]);
  if (!loaded) return null;
  return [...presentations].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" &&
    offersLinkedEnvironments(presentation.serverConfig) &&
    (preferences.autoAddLinkedEnvironments ||
      [...presentations.values()].some((item) => autoAddedVia(item.entry) === environmentId))
      ? [
          <AutoAddFrom
            key={environmentId}
            environmentId={environmentId}
            enabled={preferences.autoAddLinkedEnvironments}
          />,
        ]
      : [],
  );
}
