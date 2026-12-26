import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { connectLinkedMachine } from "~/components/LinkedEnvironmentAutoAdd";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { lookedAroundAtom } from "~/state/ownMachines";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession, sessionHasScope } from "~/state/session";

import {
  exclusively,
  finishRemovals,
  followList,
  forgetRemovedMachines,
  listToFollowAtom,
  listsLoaded,
  machineSourcesAtom,
  ownListsReadyAtom,
  dropRemovedMachines,
  retryOpenLinks,
  toDropAtom,
  writeOwnLists,
} from "./machinesState";
import { mineStore, openLinksStore, removalStore } from "./machinesStore";
import { removingAtom } from "./removing";
import { type SignInTries, signInAgainThrough } from "./signInAgain";

/** Connected machines that have said what this client may do there; before that nothing can run. */
const readyKeyAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom)]
    .flatMap(([environmentId, machine]) =>
      machine.connection.phase === "connected" &&
      sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), AuthAccessWriteScope)
        ? [environmentId]
        : [],
    )
    .toSorted()
    .join("\n"),
).pipe(Atom.withLabel("machines:ready"));

/** What did not work on a machine that is on is tried again this often. */
const RETRY_MS = 60_000;
/** A confirmation from here reaches this window and its computer in steps; none is a new list. */
const FOLLOW_AFTER_MS = 2_000;

/** Machines whose host said this client's sign-in ran out, not that it was signed out. */
const expiredKeyAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom).keys()]
    .filter((environmentId) => {
      const state = AsyncResult.getOrElse(
        get(environmentCatalog.stateAtom(environmentId)),
        () => null,
      );
      return state?.lastFailure?.failureCause === "session_expired";
    })
    .join("\n"),
).pipe(Atom.withLabel("machines:expired"));

const tries = new Map<EnvironmentId, SignInTries>();

async function signInAgain(environmentId: EnvironmentId): Promise<void> {
  const mine = new Set(mineStore.read() ?? []);
  if (!mine.has(environmentId)) return;
  const unsubscribe = appAtomRegistry.subscribe(machineSourcesAtom, () => {}, { immediate: true });
  try {
    await listsLoaded([...mine]);
    const through = signInAgainThrough({
      environmentId,
      expired: appAtomRegistry.get(expiredKeyAtom).split("\n").includes(environmentId),
      mine,
      removing: appAtomRegistry.get(removingAtom),
      sources: appAtomRegistry.get(machineSourcesAtom),
      tries: tries.get(environmentId),
      nowMillis: Date.now(),
    });
    const label = appAtomRegistry
      .get(machineSourcesAtom)
      .find((source) => source.environmentId === environmentId)?.label;
    if (through === null || label === undefined) return;
    const count = (tries.get(environmentId)?.count ?? 0) + 1;
    tries.set(environmentId, { count, lastAt: Date.now() });
    const result = await connectLinkedMachine(through, {
      environmentId,
      label,
      access: "full-access",
    }).catch(() => null);
    if (result?.type !== "connected") return;
    tries.delete(environmentId);
    await runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId, {
      reportFailure: false,
    });
  } finally {
    unsubscribe();
  }
}

/**
 * Finishes what the user asked for on machines that were off: removals first, then links. Also
 * signs this client in again where its sign-in ran out. The settings window runs it too, as it can
 * be open alone; the two take turns.
 */
export function MachinesCoordinator() {
  const ready = useAtomValue(readyKeyAtom);
  const removals = useAtomValue(removalStore.atom);
  const hasOpenLinks = useAtomValue(openLinksStore.atom, (pairs) => pairs.length > 0);
  const expired = useAtomValue(expiredKeyAtom);
  const ownLists = useAtomValue(ownListsReadyAtom);
  const toDrop = useAtomValue(toDropAtom);
  const lookedAround = useAtomValue(lookedAroundAtom);
  const listToFollow = useAtomValue(listToFollowAtom);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the user confirms their machines on another device, and this one learns of it from its own computer
  useEffect(() => {
    if (listToFollow === "") return;
    const timer = setTimeout(followList, FOLLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [listToFollow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another device removes a machine, and this one learns of it from a server
  useEffect(() => {
    if (toDrop !== "") dropRemovedMachines();
  }, [toDrop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- servers connect on their own, and the list may be confirmed in the settings window
  useEffect(() => {
    if (ownLists === "") return;
    void writeOwnLists();
    const timer = setInterval(() => void writeOwnLists(), RETRY_MS);
    return () => clearInterval(timer);
  }, [ownLists]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines connect on their own, and a removal may start in the settings window
  useEffect(() => {
    if (removals.length === 0) return;
    void forgetRemovedMachines();
    if (ready === "") return;
    void finishRemovals();
    const timer = setInterval(() => void finishRemovals(), RETRY_MS);
    return () => clearInterval(timer);
    // Its own progress changes `removals`; only a new one or a new connection starts it again.
  }, [ready, removals.length]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links wait for machines that connect on their own
  useEffect(() => {
    if (hasOpenLinks && ready !== "" && lookedAround) void retryOpenLinks(true);
  }, [ready, hasOpenLinks, lookedAround]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a host ends a sign-in on its own time, and the machine to ask may connect later
  useEffect(() => {
    if (expired === "" || ready === "") return;
    const run = () => {
      for (const id of expired.split("\n") as EnvironmentId[])
        void exclusively(() => signInAgain(id));
    };
    run();
    const timer = setInterval(run, 5 * 60_000);
    return () => clearInterval(timer);
  }, [ready, expired]);

  return null;
}
