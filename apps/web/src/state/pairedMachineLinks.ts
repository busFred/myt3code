import { linkableMachines, offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import {
  createPairedMachineLinker,
  linkPairedMachine,
  withRemovedLinkedEnvironment,
  withoutRemovedLinkedEnvironment,
  RemovedLinkedEnvironments,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthAccessWriteScope,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { carriesCredentialsSafely } from "@t3tools/shared/hostClassification";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { isLocalPrimaryOrigin } from "../environments/primary/target";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "./auth";
import { mintPairingCode } from "./peerPairingCode";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { relayEnvironmentDiscovery } from "./relay";
import { environmentSession, readPreparedConnection, sessionHasScope } from "./session";

const preference = "t3code:link-paired-machines";
export const useLinkPairedMachines = () => useLocalStorage(preference, true, Schema.Boolean);
const skippedKey = (source: EnvironmentId) => `t3code:skip-auto-link:${source}`;
const skipped = (source: EnvironmentId) =>
  readLocalStorageValue(skippedKey(source), [], RemovedLinkedEnvironments);

const REMOVED_KEY = "t3code:removed-linked-environments";
export const readRemoved = () => readLocalStorageValue(REMOVED_KEY, [], RemovedLinkedEnvironments);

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

function skipPairedMachine(source: EnvironmentId, id: EnvironmentId) {
  writeLocalStorageValue(
    skippedKey(source),
    (old) => withRemovedLinkedEnvironment(old, id),
    [],
    RemovedLinkedEnvironments,
  );
}

// Pairing publishes its catalog entry before the command returns the id to exclude.
const pending = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("pending-pairing-opt-outs"));
export async function pairWithLinkChoice<
  T extends { _tag: "Success"; value: EnvironmentId } | { _tag: "Failure" },
>(source: EnvironmentId | null, pair: () => Promise<T>, enabled?: boolean) {
  if (!source) return pair();
  appAtomRegistry.set(pending, appAtomRegistry.get(pending) + 1);
  try {
    const result = await pair();
    if (result._tag !== "Success") return result;
    const environmentId = result.value;
    if (!enabled) skipPairedMachine(source, environmentId);
    if (enabled !== undefined) {
      const saved = await runAtomCommand(appAtomRegistry, authEnvironment.setPeerLinkPreference, {
        environmentId: source,
        input: { environmentId, enabled },
      });
      if (enabled && saved._tag === "Success") {
        forgetRemovedEnvironment(environmentId);
        writeLocalStorageValue(
          skippedKey(source),
          (old) => withoutRemovedLinkedEnvironment(old, environmentId),
          [],
          RemovedLinkedEnvironments,
        );
      }
    }
    return result;
  } finally {
    appAtomRegistry.set(pending, appAtomRegistry.get(pending) - 1);
  }
}

export const autoLinkSourceAtom = Atom.make((get) => {
  const source = get(primaryEnvironmentIdAtom);
  if (!source || !get(peerLinkEnvironment.link.permissionAtom(source))) return;
  const presentations = get(environmentPresentations.presentationsAtom);
  const primary = presentations.get(source);
  if (
    primary?.connection.phase !== "connected" ||
    primary.entry.target._tag !== "PrimaryConnectionTarget" ||
    !isLocalPrimaryOrigin(primary.entry.target.httpBaseUrl) ||
    !carriesCredentialsSafely(primary.entry.target.httpBaseUrl) ||
    primary.serverConfig?.environment.capabilities.peerLinkAutoPairing !== true ||
    !offersLinkedEnvironments(primary.serverConfig) ||
    !sessionHasScope(get(environmentSession.sessionStateAtom(source)), AuthOrchestrationReadScope)
  )
    return;
  return source;
}).pipe(Atom.withLabel("auto-link-source"));

export const pairedMachinesAtom = Atom.make((get) => {
  const source = get(autoLinkSourceAtom);
  if (!source || get(pending)) return;
  const presentations = get(environmentPresentations.presentationsAtom);
  const environments = [...presentations].map(([environmentId, env]) => ({
    ...env,
    environmentId,
  }));
  const excluded = new Set([...readRemoved(), ...skipped(source)]);
  const machines = linkableMachines({
    environments,
    threadEnvironmentId: source,
    links: [],
    connect: get(relayEnvironmentDiscovery.stateValueAtom).environments,
  }).flatMap((machine) => {
    const target = presentations.get(machine.environmentId);
    if (
      !target ||
      !machine.connected ||
      !machine.urls.length ||
      excluded.has(machine.environmentId)
    )
      return [];
    const session = get(environmentSession.sessionStateAtom(machine.environmentId));
    return [
      {
        ...machine,
        entry: target.entry,
        capable:
          offersLinkedEnvironments(target.serverConfig) &&
          target.serverConfig?.environment.capabilities.peerLinkPairingCodes === true,
        writable: [AuthAccessWriteScope, ...mcpClientScopes("full-access")].every((scope) =>
          sessionHasScope(session, scope),
        ),
      },
    ];
  });
  if (!machines.some((machine) => machine.capable && machine.writable)) return;
  const list = get(peerLinkEnvironment.names({ environmentId: source, input: {} }));
  return {
    source,
    machines,
    links: AsyncResult.isSuccess(list) && !list.waiting ? list.value.links : null,
  };
}).pipe(Atom.withLabel("paired-machines-to-link"));

export const linkPairedMachines = (notify: (count: number) => void) =>
  createPairedMachineLinker(
    async (source, machine, wanted) => {
      const environmentId = machine.environmentId;
      const quiet = { reportFailure: false, reportDefect: false } as const;
      return linkPairedMachine({
        machine,
        connectionUrl: readPreparedConnection(environmentId)?.httpBaseUrl,
        mint: async () => {
          const result = await runAtomCommand(
            appAtomRegistry,
            mintPairingCode,
            { environmentId, input: { access: "full-access", automatic: true } },
            quiet,
          );
          return result._tag === "Success" ? result.value : null;
        },
        link: async (input) => {
          if (!wanted()) return false;
          const result = await runAtomCommand(
            appAtomRegistry,
            authEnvironment.linkUnlessLinked,
            { environmentId: source, input: { ...input, automatic: true } },
            quiet,
          );
          return result._tag === "Success" && !result.value.alreadyLinked;
        },
        revoke: (id) =>
          runAtomCommand(
            appAtomRegistry,
            authEnvironment.revokePairingLink,
            { environmentId, input: { id } },
            quiet,
          ),
      });
    },
    (source, count) => {
      appAtomRegistry.refresh(peerLinkEnvironment.list({ environmentId: source, input: {} }));
      appAtomRegistry.refresh(peerLinkEnvironment.names({ environmentId: source, input: {} }));
      notify(count);
    },
  );

export const skipAutoLink = (source: EnvironmentId, id: EnvironmentId) =>
  !readLocalStorageValue(preference, true, Schema.Boolean) ||
  readRemoved().includes(id) ||
  skipped(source).includes(id);
