import { useAtomValue } from "@effect/atom-react";
import { connectLinkedEnvironment } from "@t3tools/client-runtime/linked-thread";
import {
  autoAddedVia,
  createLinkedEnvironmentAutoAdder,
  RemovedLinkedEnvironments,
  withoutRemovedLinkedEnvironment,
  withRemovedLinkedEnvironment,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PeerLinkName } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { toastManager } from "./ui/toast";
import {
  linkPairedMachines,
  pairedMachinesAtom,
  rememberPeerLinks,
  skipAutoLink,
  useLinkPairedMachines,
} from "../state/pairedMachineLinks";

import { environmentCatalog } from "../connection/catalog";
import { connectPairing, reachesEnvironment } from "../connection/onboarding";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import {
  getClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { peerLinkEnvironment, usePeerLinkHosts } from "../state/peerLinks";

const REMOVED_KEY = "t3code:removed-linked-environments";
const quiet = { reportFailure: false, reportDefect: false } as const;
const NO_LINKS = Atom.make(AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>());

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
        connectPairing,
        {
          host,
          pairingCode,
          expectedEnvironmentId: link.environmentId,
          ...(autoAdd ? { autoAddedVia: viaEnvironmentId } : {}),
          refuseRedirects: true,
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

const isWanted = (environmentId: EnvironmentId) =>
  getClientSettings().autoAddLinkedEnvironments &&
  !readEntries().has(environmentId) &&
  !readRemoved().includes(environmentId);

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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs this device with machines on other hosts as links appear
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

const noPairings = Atom.make(undefined);
function LinkPairedMachines({ enabled }: { readonly enabled: boolean }) {
  const state = useAtomValue(enabled ? pairedMachinesAtom : noPairings);
  const navigate = useNavigate();
  const [sync] = useState(() =>
    linkPairedMachines((count) => {
      toastManager.add({
        type: "success",
        title: m(msg`Machines linked to this computer: ${{ count }}`),
        actionProps: {
          children: m(msg("Linked environments")),
          onClick: () =>
            void navigate({ to: "/settings/connections", hash: "linked-environments" }),
        },
      });
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile saved pairings with the primary server after connections settle
  useEffect(() => {
    if (state?.links)
      rememberPeerLinks(
        state.source,
        state.links.map((link) => link.environmentId),
      );
    void sync(
      state && {
        ...state,
        enabled,
        excluded: (id) => readRemoved().includes(id) || skipAutoLink(state.source, id),
      },
    );
  }, [enabled, state, sync]);
  return null;
}

/** Adds the machines this device's environments link to with full access, while the setting is on. */
export function LinkedEnvironmentAutoAdd() {
  const enabled = useClientSettings((settings) => settings.autoAddLinkedEnvironments);
  const hydrated = useClientSettingsHydrated();
  const [autoLink] = useLinkPairedMachines();
  const hosts = usePeerLinkHosts();
  const entries = useAtomValue(environmentCatalog.catalogValueAtom).entries;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines added through an environment that left the app follow it away
  useEffect(() => {
    void autoAdd.removeOrphaned(() => entries);
  }, [entries]);
  if (!hydrated) return null;
  return (
    <>
      <LinkPairedMachines enabled={autoLink} />
      {hosts
        .filter(
          (host) =>
            enabled ||
            [...entries.values()].some((entry) => autoAddedVia(entry) === host.environmentId),
        )
        .map((host) => (
          <AutoAddFrom
            key={host.environmentId}
            environmentId={host.environmentId}
            enabled={enabled}
          />
        ))}
    </>
  );
}
