import { linkWithMintedCode } from "@t3tools/client-runtime/link-batch";
import { linkableMachines, offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import {
  createPairedMachineLinker,
  RemovedLinkedEnvironments,
} from "@t3tools/client-runtime/linked-environment-auto-add";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type EnvironmentId,
  mcpClientScopes,
} from "@t3tools/contracts";
import { carriesCredentialsSafely } from "@t3tools/shared/hostClassification";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "./auth";
import { mintPairingCodeOn } from "./peerPairingCode";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { relayEnvironmentDiscovery } from "./relay";
import { environmentSession, sessionHasScope } from "./session";

const preference = "t3code:link-paired-machines";
export const useLinkPairedMachines = () => useLocalStorage(preference, true, Schema.Boolean);
const skippedKey = (source: EnvironmentId) => `t3code:skip-auto-link:${source}`;
const skipped = (source: EnvironmentId) =>
  readLocalStorageValue(skippedKey(source), [], RemovedLinkedEnvironments);

// Remember links we see too, so forgetting one on another client cannot cause us to recreate it.
export function rememberPeerLinks(source: EnvironmentId, ids: ReadonlyArray<EnvironmentId>) {
  const known = skipped(source);
  if (ids.every((id) => known.includes(id))) return;
  writeLocalStorageValue(
    skippedKey(source),
    (old) => [...new Set([...old, ...ids])],
    [],
    RemovedLinkedEnvironments,
  );
}

// Pairing publishes its catalog entry before the command returns the id to exclude.
const pending = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("pending-pairing-opt-outs"));
export async function pairWithoutLink<
  T extends { _tag: "Success"; value: EnvironmentId } | { _tag: "Failure" },
>(source: EnvironmentId | null, pair: () => Promise<T>) {
  if (!source) return pair();
  appAtomRegistry.set(pending, appAtomRegistry.get(pending) + 1);
  try {
    const result = await pair();
    if (result._tag === "Success") rememberPeerLinks(source, [result.value]);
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
    !carriesCredentialsSafely(primary.entry.target.httpBaseUrl) ||
    !offersLinkedEnvironments(primary.serverConfig) ||
    !sessionHasScope(get(environmentSession.sessionStateAtom(source)), AuthAccessReadScope)
  )
    return;
  return source;
}).pipe(Atom.withLabel("auto-link-source"));

export const pairedMachinesAtom = Atom.make((get) => {
  const source = get(autoLinkSourceAtom);
  if (!source) return;
  const presentations = get(environmentPresentations.presentationsAtom);
  const environments = [...presentations].map(([environmentId, env]) => ({
    ...env,
    environmentId,
  }));
  const machines = linkableMachines({
    environments,
    threadEnvironmentId: source,
    links: [],
    connect: get(relayEnvironmentDiscovery.stateValueAtom).environments,
  }).flatMap((machine) => {
    const target = presentations.get(machine.environmentId);
    if (!target || !machine.connected || !machine.urls.length) return [];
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
  const list = get(peerLinkEnvironment.list({ environmentId: source, input: {} }));
  return {
    source,
    machines,
    links: AsyncResult.isSuccess(list) && !list.waiting && !get(pending) ? list.value.links : null,
  };
}).pipe(Atom.withLabel("paired-machines-to-link"));

export const linkPairedMachines = (notify: (count: number) => void) =>
  createPairedMachineLinker(
    async (source, machine, wanted) => {
      const outcome = await linkWithMintedCode({
        machine,
        access: "full-access",
        mint: mintPairingCodeOn,
        link: async (input) => {
          if (!wanted()) return Result.fail("cancelled");
          const result = await runAtomCommand(
            appAtomRegistry,
            authEnvironment.linkUnlessLinked,
            { environmentId: source, input },
            { reportFailure: false, reportDefect: false },
          );
          if (result._tag === "Success" && result.value.alreadyLinked) {
            rememberPeerLinks(source, [machine.environmentId]);
            return Result.fail("already linked");
          }
          return result._tag === "Success"
            ? Result.succeed(result.value)
            : Result.fail(squashAtomCommandFailure(result));
        },
      });
      if (outcome.kind !== "linked") return false;
      rememberPeerLinks(source, [machine.environmentId]);
      return true;
    },
    (source, count) => {
      appAtomRegistry.refresh(peerLinkEnvironment.list({ environmentId: source, input: {} }));
      appAtomRegistry.refresh(peerLinkEnvironment.names({ environmentId: source, input: {} }));
      notify(count);
    },
  );

export const skipAutoLink = (source: EnvironmentId, id: EnvironmentId) =>
  !readLocalStorageValue(preference, true, Schema.Boolean) || skipped(source).includes(id);
