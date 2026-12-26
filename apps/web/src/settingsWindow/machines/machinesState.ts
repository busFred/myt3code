import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { linkableMachines, offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  type AuthAccessSnapshot,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  CLOUD_CONNECT_SESSION_SUBJECT,
} from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import {
  isRemovedMachine,
  setRemovalNote,
  setRemovedMachine,
} from "@t3tools/shared/everywhereMachines";
import { mergeEverywhere } from "@t3tools/shared/everywhereSettings";
import { carriesCredentialsSafely } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";
import {
  forgetRemovedEnvironment,
  readRemoved,
  rememberRemovedEnvironment,
} from "~/state/pairedMachineLinks";
import {
  isLeftOut,
  isOwnerSession,
  isRemoved,
  lookedAroundAtom,
  machineMarksAtom,
} from "~/state/ownMachines";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { setPeerLinkExpiry } from "~/state/peerLinkSessions";
import { mintPairingCode } from "~/state/peerPairingCode";
import { environmentPresentations } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { serverEnvironment } from "~/state/server";
import { environmentSession, sessionHasScope } from "~/state/session";
import { waitForAtomValue } from "~/state/waitForAtomValue";

import { everywhereLoadedAtom } from "../everywhere/copyAtoms";
import { changeEverywhereEntries } from "../everywhere/everywhereStore";
import {
  buildMachineList,
  type ComputerRow,
  type MachineClient,
  type MachineSource,
  type SignInToKeep,
} from "./machineList";
import {
  linkedOutcome,
  type LinkMachine,
  type LinkPair,
  linkPairKey,
  type LinkPairOutcome,
  type LinkPairPlan,
  openLinksOf,
  planLinks,
  runLinkPlan,
} from "./machineLinks";
import {
  afterRemovalCheck,
  isRemovalFinished,
  type MachineRemoval,
  type RemovalOps,
  removalGoesOn,
  runRemovalOn,
} from "./machineRemoval";
import {
  askedStore,
  changeRemoval,
  mineStore,
  openLinksStore,
  ownListChangesStore,
  removalStore,
  saidStore,
  setLinkOpen,
} from "./machinesStore";
import {
  changedOwnList,
  changesForConfirmed,
  followedList,
  type OwnListChange,
  withOwnListChanges,
  withoutMachines,
} from "./ownMachineLists";
import { isBeingRemoved, removingAtom, takenBackAtom } from "./removing";
import { hasNote, noteKey, noteRemoval } from "./sharedRemovals";

const NEVER = { _tag: "never" } as const;
const QUIET = { reportFailure: false, reportDefect: false } as const;
const READ_TIMEOUT_MS = 12_000;

const accessAtom = (environmentId: EnvironmentId) =>
  authEnvironment.accessChanges({ environmentId, input: null });
const linksAtom = (environmentId: EnvironmentId) =>
  peerLinkEnvironment.list({ environmentId, input: {} });

const accessSnapshotOf = (
  result: Atom.Type<ReturnType<typeof accessAtom>>,
): AuthAccessSnapshot | null => {
  const event = AsyncResult.getOrElse(result, () => null);
  return result._tag !== "Failure" && event?.type === "snapshot" ? event.payload : null;
};
const linksOf = (
  result: Atom.Type<ReturnType<typeof linksAtom>>,
): ReadonlyArray<PeerLinkSummary> | null => (result._tag === "Success" ? result.value.links : null);

/** Every saved machine with its sign-ins and links, live while something reads it. */
export const machineSourcesAtom = Atom.make((get): ReadonlyArray<MachineSource> => {
  const local = window.desktopBridge === undefined ? null : get(localEnvironmentIdAtom);
  const machines = [...get(environmentPresentations.presentationsAtom)].toSorted(
    ([leftId, left], [rightId, right]) =>
      Number(rightId === local) - Number(leftId === local) ||
      left.entry.target.label.localeCompare(right.entry.target.label, undefined, { numeric: true }),
  );
  return machines.map(([environmentId, machine]) => {
    const online = machine.connection.phase === "connected";
    const readable =
      online &&
      sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), AuthAccessReadScope);
    const holdsLinks = machine.serverConfig?.environment.capabilities.peerLinks === true;
    return {
      environmentId,
      label: machine.entry.target.label,
      kind: resolveEnvironmentMachineKind(machine.serverConfig),
      online,
      thisComputer: environmentId === local,
      access: readable ? accessSnapshotOf(get(accessAtom(environmentId))) : null,
      links: !readable ? null : holdsLinks ? linksOf(get(linksAtom(environmentId))) : [],
    };
  });
}).pipe(Atom.withLabel("machines:sources"));

/** The key this app signs with, read from its own key store. */
const appKeyAtom = connectionAtomRuntime
  .atom(
    Effect.gen(function* () {
      const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
      return yield* signer.thumbprint;
    }),
  )
  .pipe(Atom.keepAlive, Atom.withLabel("machines:app-key"));

export const machineListAtom = Atom.make((get) =>
  buildMachineList({
    sources: get(machineSourcesAtom),
    said: get(saidStore.atom),
    appKey: AsyncResult.getOrElse(get(appKeyAtom), () => null),
  }),
).pipe(Atom.withLabel("machines:list"));

/** The same machines as places to link from and to. */
export const linkMachinesAtom = Atom.make((get): ReadonlyArray<LinkMachine> => {
  const presentations = get(environmentPresentations.presentationsAtom);
  const addresses = new Map(
    linkableMachines({
      environments: [...presentations].map(([environmentId, machine]) => ({
        ...machine,
        environmentId,
      })),
      threadEnvironmentId: null,
      links: [],
      connect: get(relayEnvironmentDiscovery.stateValueAtom).environments,
    }).map((machine) => [machine.environmentId, machine.urls]),
  );
  return get(machineSourcesAtom).map((source) => {
    const config = presentations.get(source.environmentId)?.serverConfig;
    const session = get(environmentSession.sessionStateAtom(source.environmentId));
    return {
      environmentId: source.environmentId,
      label: source.label,
      online: source.online,
      full: AuthStandardClientScopes.every((scope) => sessionHasScope(session, scope)),
      limited: AuthStandardClientScopes.some((scope) => sessionDeniesScope(session, scope)),
      canLink:
        offersLinkedEnvironments(config) &&
        config?.environment.capabilities.peerLinkPairingCodes === true,
      urls: (addresses.get(source.environmentId) ?? []).filter(carriesCredentialsSafely),
      allUrls: addresses.get(source.environmentId) ?? [],
      links: source.links,
    };
  });
}).pipe(Atom.withLabel("machines:linkable"));

/** One change at a time over every window of this app, where the browser can tell. */
export async function exclusively(
  task: () => Promise<void>,
  lock = "t3code:machines",
): Promise<void> {
  if (typeof navigator === "undefined" || navigator.locks === undefined) return task();
  await navigator.locks.request(lock, task);
}

/** Keeps the machines' lists live for as long as `task` runs. */
async function withSources<A>(task: () => Promise<A>): Promise<A> {
  const unsubscribe = appAtomRegistry.subscribe(linkMachinesAtom, () => {}, { immediate: true });
  try {
    return await task();
  } finally {
    unsubscribe();
  }
}

const sourceOf = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(machineSourcesAtom).find((source) => source.environmentId === environmentId);

/**
 * Asks the machine for its lists again. What was known before a disconnect, or before a change
 * this client just made, never counts as its answer.
 */
async function readAgain(environmentId: EnvironmentId): Promise<boolean> {
  const access = accessAtom(environmentId);
  const before = accessSnapshotOf(appAtomRegistry.get(access));
  appAtomRegistry.refresh(access);
  const fresh = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: access,
    predicate: (result) => {
      const now = accessSnapshotOf(result);
      return now !== null && now !== before;
    },
    timeoutMs: READ_TIMEOUT_MS,
  });
  if (!fresh) return false;
  const links = linksAtom(environmentId);
  appAtomRegistry.refresh(links);
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: links,
    predicate: (result) => result._tag !== "Initial" && !result.waiting,
    timeoutMs: READ_TIMEOUT_MS,
  });
}

const removalOps: RemovalOps = {
  appKey: async () => {
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: appKeyAtom,
      predicate: (result) => result._tag !== "Initial",
      timeoutMs: READ_TIMEOUT_MS,
    });
    return AsyncResult.getOrElse(appAtomRegistry.get(appKeyAtom), () => null);
  },
  read: async (environmentId) => {
    const fresh = await readAgain(environmentId);
    const sources = appAtomRegistry.get(machineSourcesAtom);
    return fresh ? sources : sources.filter((source) => source.environmentId !== environmentId);
  },
  cancelCodes: async (environmentId) => {
    if (!(await readAgain(environmentId))) return;
    for (const code of sourceOf(environmentId)?.access?.pairingLinks ?? []) {
      // One waiting for approval is another device's, and gets in only when approved.
      if (code.connectDeviceRequest !== undefined) continue;
      await runAtomCommand(
        appAtomRegistry,
        authEnvironment.revokePairingLink,
        { environmentId, input: { id: code.id } },
        QUIET,
      );
    }
  },
  refuseAutoLink: async (environmentId, removed) => {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.setPeerLinkPreference,
      { environmentId, input: { environmentId: removed, enabled: false } },
      QUIET,
    );
  },
  askBeforeConnect: async (environmentId) => {
    await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { requireConnectDeviceApproval: true } } },
      QUIET,
    );
  },
  unlink: async (environmentId, removed) => {
    await runAtomCommand(
      appAtomRegistry,
      peerLinkEnvironment.unlink,
      { environmentId, input: { environmentId: removed } },
      QUIET,
    );
  },
  revokeSession: async (environmentId, sessionId) => {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.revokeClient,
      { environmentId, input: { sessionId } },
      QUIET,
    );
  },
  revokeConnectKey: async (environmentId, key) => {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.revokeConnectDevice,
      { environmentId, input: { proofKeyThumbprint: key } },
      QUIET,
    );
  },
  revokeInvite: async (environmentId, id) => {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.revokeAppInvite,
      { environmentId, input: { id } },
      QUIET,
    );
  },
};

const marks = () => appAtomRegistry.get(machineMarksAtom);

/** Machines the user took back, by a new tick or by adding them again. Tells every device. */
export function takeBack(ids: ReadonlyArray<EnvironmentId>): void {
  const removed = ids.filter((id) => isRemovedMachine(marks(), id));
  if (removed.length === 0) return;
  askedStore.update((asked) => asked.filter((id) => !removed.includes(id)));
  const known = marks();
  changeEverywhereEntries((entries, now) =>
    removed.reduce(
      (all, id) => setRemovedMachine(all, id, false, now),
      mergeEverywhere(entries, known, now),
    ),
  );
}

/** Machines this device still keeps somewhere though they were removed. */
export const toDropAtom = Atom.make((get) => {
  // Before, the removals could not be kept in this app's own copy.
  if (!get(everywhereLoadedAtom)) return "";
  return [
    ...new Set([
      ...(get(mineStore.atom) ?? []),
      ...get(openLinksStore.atom).flatMap(({ from, to }) => [from, to]),
      ...Object.entries(get(ownListChangesStore.atom)).flatMap(([id, { add }]) => [
        id as EnvironmentId,
        ...add,
      ]),
    ]),
  ]
    .filter((id) => isRemoved(id, get))
    .join("\n");
}).pipe(Atom.withLabel("machines:to-drop"));

/**
 * Drops removed machines from everything this device keeps, for good. It first keeps what the others
 * say of removals: the only machine that told of one may be off a moment later.
 */
export function dropRemovedMachines(): void {
  if (!appAtomRegistry.get(everywhereLoadedAtom)) return;
  const known = marks();
  changeEverywhereEntries((entries, now) => mergeEverywhere(entries, known, now), { quiet: true });
  const isGone = (id: EnvironmentId) => isRemoved(id);
  if (mineStore.read()?.some(isGone)) {
    mineStore.update((mine) => mine?.filter((id) => !isGone(id)) ?? null);
  }
  if (openLinksStore.read().some(({ from, to }) => isGone(from) || isGone(to))) {
    openLinksStore.update((pairs) => pairs.filter(({ from, to }) => !isGone(from) && !isGone(to)));
  }
  const waiting = ownListChangesStore.read();
  const without = withoutMachines(waiting, isGone);
  if (without !== waiting) {
    ownListChangesStore.update((changes) => withoutMachines(changes, isGone));
  }
}

/** Connected machines on T3 Connect where any device of that account gets in unasked. */
export const openToConnectAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const discovered = get(relayEnvironmentDiscovery.stateValueAtom).environments;
  return get(machineSourcesAtom).flatMap(({ environmentId, access }) => {
    const settings = get(serverEnvironment.configValueAtom(environmentId))?.settings;
    const used =
      discovered.has(environmentId) ||
      (access?.connectDevices?.length ?? 0) > 0 ||
      access?.clientSessions.some((session) => session.subject === CLOUD_CONNECT_SESSION_SUBJECT);
    return used === true && settings?.requireConnectDeviceApproval === false ? [environmentId] : [];
  });
}).pipe(Atom.withLabel("machines:open-to-connect"));

/** Whether this client's sign-in on a machine may sign others out there. */
export const canFinishRemovalOn = (environmentId: EnvironmentId) =>
  sourceOf(environmentId)?.online === true &&
  sessionHasScope(
    appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId)),
    AuthAccessWriteScope,
  );

/** Notes how far removals are, unless the user stopped the note, and closes finished ones. */
function closeFinishedRemovals() {
  const open = removalStore.read();
  const known = marks();
  const noted = open.filter((removal) => hasNote(known, removal));
  if (noted.length > 0) {
    changeEverywhereEntries(
      (entries, now) =>
        noted.reduce(
          (all, removal) => noteRemoval(all, removal, now),
          mergeEverywhere(entries, known, now),
        ),
      { quiet: true },
    );
  }
  // One added again elsewhere stays until the user answered.
  const takenBack = appAtomRegistry.get(takenBackAtom);
  const isDone = (removal: MachineRemoval) =>
    isRemovalFinished(removal) && !takenBack.has(removal.id);
  if (open.some(isDone)) {
    removalStore.update((removals) => removals.filter((removal) => !isDone(removal)));
  }
}

/** Goes over every machine that still waits and is connected, until no more can be done now. */
export const finishRemovals = () =>
  exclusively(() =>
    withSources(async () => {
      const failed = new Set<string>();
      for (;;) {
        const takenBack = appAtomRegistry.get(takenBackAtom);
        const next = removalStore
          .read()
          .flatMap((removal) =>
            removalGoesOn(removal, takenBack.has(removal.id)).map(({ environmentId }) => ({
              removal,
              environmentId,
            })),
          )
          .find(
            ({ removal, environmentId }) =>
              !failed.has(`${removal.id}>${environmentId}`) && canFinishRemovalOn(environmentId),
          );
        if (next === undefined) break;
        const { removal, environmentId } = next;
        const result = await runRemovalOn(removal, environmentId, removalOps).catch(() => ({
          clean: false,
          found: false,
        }));
        if (!result.clean) {
          failed.add(`${removal.id}>${environmentId}`);
          continue;
        }
        changeRemoval(removal.id, (current) =>
          afterRemovalCheck(current, environmentId, result.found),
        );
        closeFinishedRemovals();
      }
    }),
  );

/**
 * Gives a removal up, this device's own or one another device noted. What was signed out stays
 * signed out, and the machine stays off the list until it is ticked or added again.
 */
export function stopRemoval(id: string): void {
  const own = removalStore.read().find((removal) => removal.id === id);
  removalStore.update((removals) => removals.filter((removal) => removal.id !== id));
  const known = marks();
  changeEverywhereEntries((entries, now) =>
    setRemovalNote(
      mergeEverywhere(entries, known, now),
      own === undefined ? id : noteKey(own),
      undefined,
      now,
    ),
  );
}

/** The user's answer when a machine this device removed was added again on another one; see `startRemoval`. */
export function answerTakenBack(id: string, isMine: boolean): boolean {
  const removal = removalStore.read().find((candidate) => candidate.id === id);
  const environmentId = removal?.environmentId ?? null;
  if (removal === undefined || environmentId === null) return true;
  if (isMine) {
    stopRemoval(id);
    forgetRemovedEnvironment(environmentId);
    askedStore.update((asked) => asked.filter((other) => other !== environmentId));
    return true;
  }
  return runRemoval({
    ...removal,
    startedAt: new Date().toISOString(),
    machines: removal.machines.map((machine) => ({ ...machine, state: "waiting" as const })),
  });
}

export interface RemovalChoice {
  readonly name: string;
  /** Set to remove a computer; null for a phone or another client. */
  readonly computer: ComputerRow | null;
  readonly clients: ReadonlyArray<MachineClient>;
  /** Link sign-ins the user ticked by the name they carry. */
  readonly linkNames: ReadonlyArray<string>;
  readonly askConnect: boolean;
}

/**
 * Starts a removal: recorded first, so nothing can link it again while it runs. False when there
 * was no room to tell the user's other devices; it is signed out all the same.
 */
export function startRemoval(choice: RemovalChoice): boolean {
  const sources = appAtomRegistry.get(machineSourcesAtom);
  const computer = choice.computer?.environmentId ?? null;
  // Only the removed computer knows for certain which link sign-ins are its own.
  const ownLinks = sources.find((source) => source.environmentId === computer)?.links ?? [];
  const removal: MachineRemoval = {
    id: randomUUID(),
    name: choice.name,
    environmentId: computer,
    keys: choice.clients.flatMap(({ key }) => (key === null ? [] : [key])),
    linkNames: choice.linkNames,
    askConnect: choice.askConnect,
    startedAt: new Date().toISOString(),
    machines: sources
      .filter((source) => source.environmentId !== computer)
      .map(({ environmentId, label }) => ({
        environmentId,
        label,
        state: "waiting" as const,
        sessionIds: [
          ...ownLinks.flatMap((link) =>
            link.environmentId === environmentId && link.peerSessionId !== undefined
              ? [link.peerSessionId]
              : [],
          ),
          ...choice.clients.flatMap((client) =>
            client.key !== null
              ? []
              : client.places.flatMap((place): AuthSessionId[] =>
                  place.environmentId === environmentId && place.session !== null
                    ? [place.session.sessionId]
                    : [],
                ),
          ),
        ],
      })),
  };
  return runRemoval(removal);
}

function runRemoval(removal: MachineRemoval): boolean {
  const computer = removal.environmentId;
  removalStore.update((removals) => [
    ...removals.filter(
      (other) => other.id !== removal.id && (computer === null || other.environmentId !== computer),
    ),
    removal,
  ]);
  const known = marks();
  // Apart from the note, which must not cost the other devices the mark when there is no room.
  const isMarked =
    computer === null ||
    changeEverywhereEntries(
      (entries, now) =>
        setRemovedMachine(mergeEverywhere(entries, known, now), computer, true, now),
      { quiet: true },
    );
  changeEverywhereEntries((entries, now) => noteRemoval(entries, removal, now), { quiet: true });
  if (computer !== null) {
    const drop = { add: [], drop: [], removed: [computer] };
    ownListChangesStore.update((waiting) =>
      withOwnListChanges(
        waiting,
        Object.fromEntries(removal.machines.map(({ environmentId }) => [environmentId, drop])),
      ),
    );
    dropRemovedMachines();
    void forgetRemovedMachines();
  }
  void finishRemovals();
  return isMarked;
}

/** Drops removed computers from this window's own connections. */
export async function forgetRemovedMachines(): Promise<void> {
  const saved = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  for (const { environmentId } of removalStore.read()) {
    if (environmentId === null || !saved.has(environmentId)) continue;
    rememberRemovedEnvironment(environmentId);
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId, QUIET);
  }
}

/** Why the linking machine refused, in its own words. The request layer wraps its answer. */
function failureDetail(error: unknown): string | null {
  let current = error;
  for (let depth = 0; depth < 5 && Predicate.isObject(current); depth += 1) {
    if (Predicate.isTagged(current, "EnvironmentPeerLinkFailedError")) {
      return Predicate.hasProperty(current, "detail") && typeof current.detail === "string"
        ? current.detail
        : null;
    }
    current = Predicate.hasProperty(current, "cause") ? current.cause : undefined;
  }
  return null;
}

/**
 * Makes `pair.from` able to work on `pair.to`, with a code this client mints there itself.
 * `automatic` respects a link the user once turned off on that machine; a click does not.
 */
async function linkPair(pair: LinkPair, automatic: boolean): Promise<LinkPairOutcome> {
  const target = appAtomRegistry
    .get(linkMachinesAtom)
    .find((machine) => machine.environmentId === pair.to);
  const [url, ...alternateUrls] = target?.urls ?? [];
  if (target === undefined || url === undefined) {
    return { kind: "blocked", reason: "no_address" };
  }
  const minted = await runAtomCommand(
    appAtomRegistry,
    mintPairingCode,
    {
      environmentId: pair.to,
      input: { access: "full-access", lifetime: NEVER, automatic: true },
    },
    QUIET,
  );
  if (minted._tag !== "Success") return { kind: "failed", detail: null };
  const linked = await runAtomCommand(
    appAtomRegistry,
    authEnvironment.linkUnlessLinked,
    {
      environmentId: pair.from,
      input: {
        url,
        ...(alternateUrls.length === 0 ? {} : { alternateUrls }),
        expectedEnvironmentId: pair.to,
        expectedLabel: target.label,
        pairingCode: minted.value.credential,
        access: "full-access",
        ...(automatic ? { automatic: true as const } : {}),
      },
    },
    QUIET,
  );
  if (linked._tag !== "Success" || linked.value.alreadyLinked) {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.revokePairingLink,
      { environmentId: pair.to, input: { id: minted.value.id } },
      QUIET,
    );
  }
  appAtomRegistry.refresh(linksAtom(pair.from));
  appAtomRegistry.refresh(peerLinkEnvironment.names({ environmentId: pair.from, input: {} }));
  // Its message names the machines only; any other failure may carry the code.
  return linked._tag === "Success"
    ? linkedOutcome(linked.value.link, Date.now())
    : { kind: "failed", detail: failureDetail(squashAtomCommandFailure(linked)) };
}

async function keepLink(pair: LinkPair, link: PeerLinkSummary): Promise<LinkPairOutcome> {
  const outcome = await setPeerLinkExpiry(pair.from, link, NEVER);
  return outcome.kind === "done" ? { kind: "done" } : { kind: "failed", detail: null };
}

/** Runs `plan` and remembers what did not work, for `retryOpenLinks`. */
export const runLinks = (
  plan: ReadonlyArray<LinkPairPlan>,
  onOutcome: (pair: LinkPair, outcome: LinkPairOutcome) => void,
  automatic = false,
) =>
  exclusively(() =>
    withSources(() =>
      runLinkPlan({
        plan,
        link: (pair) => linkPair(pair, automatic),
        keep: keepLink,
        isRemoving: isBeingRemoved,
        onOutcome: (pair, outcome) => {
          setLinkOpen(
            pair,
            outcome.kind === "failed" ||
              (outcome.kind === "blocked" && outcome.reason === "offline"),
          );
          onOutcome(pair, outcome);
        },
      }),
    ),
  );

/** Tries the links left open again. Only machines that are connected now are asked. */
export async function retryOpenLinks(automatic: boolean): Promise<void> {
  // One of them may have been removed on another device meanwhile.
  if (!appAtomRegistry.get(lookedAroundAtom)) return;
  // Links are only for machines still confirmed, whatever was meant when the pair was stored.
  const mine = (mineStore.read() ?? []).filter((id) => !isRemoved(id));
  if (openLinksOf(openLinksStore.read(), mine) !== openLinksStore.read()) {
    openLinksStore.update((pairs) => openLinksOf(pairs, mine));
  }
  const open = new Set(openLinksStore.read().map(linkPairKey));
  if (open.size === 0) return;
  await withSources(async () => {
    const ids = openLinksStore.read().flatMap(({ from, to }) => [from, to]);
    await listsLoaded(ids);
    const plan = planLinks({
      machines: appAtomRegistry.get(linkMachinesAtom),
      chosen: new Set(ids),
      removing: appAtomRegistry.get(removingAtom),
    });
    const planned = new Set(plan.map(linkPairKey));
    // Made meanwhile by something else.
    for (const pair of openLinksStore.read()) {
      if (!planned.has(linkPairKey(pair))) setLinkOpen(pair, false);
    }
    await runLinks(
      plan.filter(
        (step) =>
          open.has(linkPairKey(step)) && !(step.action === "none" && step.blocked === "offline"),
      ),
      () => {},
      automatic,
    );
  });
}

/** Waits until each connected machine among `ids` has said what it links to. */
export const listsLoaded = (ids: ReadonlyArray<EnvironmentId>) =>
  waitForAtomValue({
    registry: appAtomRegistry,
    atom: machineSourcesAtom,
    predicate: (sources) =>
      sources.every(
        (source) => !ids.includes(source.environmentId) || !source.online || source.links !== null,
      ),
    timeoutMs: READ_TIMEOUT_MS,
  });

export async function keepSignedIn(signIns: ReadonlyArray<SignInToKeep>): Promise<void> {
  for (const { environmentId, session } of signIns) {
    await runAtomCommand(
      appAtomRegistry,
      authEnvironment.renewClient,
      {
        environmentId,
        input: { sessionId: session.sessionId, lifetime: NEVER, expectedSubject: session.subject },
      },
      QUIET,
    );
  }
}

/**
 * The user said which machines are theirs, and which of the offered ones are not. `now` are the
 * ones they ticked or added just now: only that brings a removed machine back.
 */
export function confirmMine(
  ids: ReadonlyArray<EnvironmentId>,
  unticked: ReadonlyArray<EnvironmentId>,
  now: ReadonlySet<EnvironmentId>,
): void {
  takeBack(ids.filter((id) => now.has(id)));
  const mine = ids.filter((id) => !isRemoved(id));
  for (const id of mine) if (readRemoved().includes(id)) forgetRemovedEnvironment(id);
  const changes = changesForConfirmed({ mine, unticked, before: mineStore.read() ?? [] });
  mineStore.update(() => mine);
  openLinksStore.update((pairs) => openLinksOf(pairs, mine));
  // Last: another window writes it at once, and must already know these machines as the user's.
  ownListChangesStore.update((waiting) => withOwnListChanges(waiting, changes));
}

/** Servers whose list of own machines waits for a change and can take it now. */
export const ownListsReadyAtom = Atom.make((get) =>
  (Object.keys(get(ownListChangesStore.atom)) as EnvironmentId[])
    .filter(
      (environmentId) =>
        get(environmentPresentations.presentationAtom(environmentId))?.connection.phase ===
          "connected" &&
        get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
          .ownMachines === true &&
        // Without every right the server hides its list, and a change would look already made.
        isOwnerSession(get(environmentSession.sessionStateAtom(environmentId))),
    )
    .join("\n"),
).pipe(Atom.withLabel("machines:own-lists-ready"));

/**
 * What to write of a waiting change now: only a machine still the user's is told to trust others,
 * and one taken back on another device since is not dropped.
 */
export const ownListChangeFor = (
  environmentId: EnvironmentId,
  change: OwnListChange,
  get?: Parameters<typeof isLeftOut>[1],
): OwnListChange => ({
  add: isLeftOut(environmentId, get) ? [] : change.add,
  drop: [...change.drop, ...(change.removed ?? []).filter((id) => isRemoved(id, get))],
});

/**
 * What this device's list should become, as the user confirmed it on another device. Only the
 * desktop app follows, and only its own computer: a page comes from a server that may be someone
 * else's. While a change from here still waits for that computer, this device's word counts.
 */
export const listToFollowAtom = Atom.make((get): string => {
  const local = get(localEnvironmentIdAtom);
  if (window.desktopBridge === undefined || local === null) return "";
  if (get(ownListChangesStore.atom)[local] !== undefined) return "";
  const own = get(environmentPresentations.presentationsAtom).get(local);
  if (own?.connection.phase !== "connected") return "";
  if (!isOwnerSession(get(environmentSession.sessionStateAtom(local)))) return "";
  const held = get(serverEnvironment.configValueAtom(local))?.settings.ownMachines ?? [];
  const next = followedList({
    mine: get(mineStore.atom),
    local,
    held: held.filter((id) => !isRemoved(id, get)),
    saved: new Set(get(environmentPresentations.presentationsAtom).keys()),
  });
  return next === null ? "" : next.toSorted().join("\n");
}).pipe(Atom.withLabel("machines:list-to-follow"));

export function followList(): void {
  const next = appAtomRegistry.get(listToFollowAtom);
  if (next !== "") mineStore.update(() => next.split("\n") as EnvironmentId[]);
}

/** Tells the servers that can be reached with whom to exchange settings. */
export const writeOwnLists = () =>
  exclusively(async () => {
    for (const id of appAtomRegistry.get(ownListsReadyAtom).split("\n")) {
      const environmentId = id as EnvironmentId;
      const change = ownListChangesStore.read()[environmentId];
      const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
      if (change === undefined || config === null) continue;
      const now = ownListChangeFor(environmentId, change);
      const next = changedOwnList(config.settings.ownMachines, now);
      if (next !== null) {
        const written = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          { environmentId, input: { patch: { ownMachines: next } } },
          QUIET,
        );
        // Done only once the server really holds it.
        if (written._tag !== "Success" || changedOwnList(written.value.ownMachines, now) !== null) {
          continue;
        }
      }
      // It does not count as the user's here yet, so what was left out is still to be said.
      if (now.add.length < change.add.length) continue;
      ownListChangesStore.update((waiting) => {
        const { [environmentId]: done, ...others } = waiting;
        // Changed again meanwhile: the next run writes that.
        return JSON.stringify(done) === JSON.stringify(change) ? others : waiting;
      });
    }
  }, "t3code:own-machine-lists");
