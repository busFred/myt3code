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
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import {
  connectExpectedPairingUrl,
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
const NO_LINK_NAMES = Atom.make(
  AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>(),
);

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

const autoAdd = createLinkedEnvironmentAutoAdder((viaEnvironmentId, link) =>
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
        },
        quiet,
      );
      return result._tag === "Success";
    },
  }),
);

const isWanted = (environmentId: EnvironmentId) => {
  const preferences = readPreferences();
  return (
    appAtomRegistry.get(preferencesLoadedAtom) &&
    preferences.autoAddLinkedEnvironments &&
    !preferences.removedLinkedEnvironments.includes(environmentId) &&
    !appAtomRegistry.get(environmentPresentations.presentationsAtom).has(environmentId)
  );
};

function AutoAddFrom({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const mayPair = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(environmentId));
  const names = useAtomValue(
    mayPair ? peerLinkEnvironment.names({ environmentId, input: {} }) : NO_LINK_NAMES,
  );
  const links = AsyncResult.isSuccess(names) ? names.value.links : undefined;
  useEffect(() => {
    if (links === undefined) return;
    void autoAdd({ viaEnvironmentId: environmentId, links, isWanted });
  }, [environmentId, links]);
  return null;
}

/** apps/mobile's LinkedEnvironmentAutoAdd: adds machines linked with full access, while on. */
export function LinkedEnvironmentAutoAdd() {
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  if (!loaded || !preferences.autoAddLinkedEnvironments) return null;
  return [...presentations].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" &&
    offersLinkedEnvironments(presentation.serverConfig)
      ? [<AutoAddFrom key={environmentId} environmentId={environmentId} />]
      : [],
  );
}
