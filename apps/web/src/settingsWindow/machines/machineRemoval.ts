import { type AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DESKTOP_APP_SESSION_SUBJECTS, MCP_CLIENT_SESSION_SUBJECT } from "@t3tools/contracts/auth";
import * as Schema from "effect/Schema";

import { linkSessionName, linkSessionOwners, type MachineSource, ownKeysOn } from "./machineList";

/**
 * `waiting`: not signed out there yet. `recheck`: it was, but the removed one could have come
 * back in through another machine since, so it is looked at once more. `clean`: nothing left.
 */
const RemovalState = Schema.Literals(["waiting", "recheck", "clean"]);

const RemovalMachine = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  state: RemovalState,
  /** Sign-ins there the user picked that carry no key, by session id. */
  sessionIds: Schema.Array(Schema.String),
});

/**
 * A removal this client started and finishes by itself, whenever it is connected to a machine
 * that still waits. Kept on this device only: a copy another machine could write must never make
 * this client sign anything out.
 */
export const MachineRemoval = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Set for a computer: links in both directions go too. */
  environmentId: Schema.NullOr(EnvironmentId),
  keys: Schema.Array(Schema.String),
  /** Names of link sign-ins the user ticked, for a computer that can't say which are its own. */
  linkNames: Schema.Array(Schema.String),
  /**
   * Also have machines ask before a new T3 Connect device joins. Without it, a device still signed
   * in to the user's T3 Connect account comes straight back.
   */
  askConnect: Schema.Boolean,
  startedAt: Schema.String,
  machines: Schema.Array(RemovalMachine),
});
export type MachineRemoval = typeof MachineRemoval.Type;
export const MachineRemovals = Schema.Array(MachineRemoval);

/** What is left to sign out on one machine. */
export interface RemovalWork {
  readonly sessionIds: ReadonlyArray<AuthSessionId>;
  readonly connectKeys: ReadonlyArray<string>;
  readonly inviteIds: ReadonlyArray<string>;
  readonly unlink: boolean;
}

const isRemovalWorkDone = (work: RemovalWork) =>
  work.sessionIds.length === 0 &&
  work.connectKeys.length === 0 &&
  work.inviteIds.length === 0 &&
  !work.unlink;

/**
 * What `removal` still has on `source`, from that machine's own lists; null while they are
 * unknown. This client's own sign-in is never part of it.
 */
export function removalWork(
  removal: MachineRemoval,
  source: MachineSource,
  sources: ReadonlyArray<MachineSource>,
  appKey: string | null,
): RemovalWork | null {
  const { access, links } = source;
  if (access === null || (removal.environmentId !== null && links === null)) return null;
  const picked = new Set(
    removal.machines.find((machine) => machine.environmentId === source.environmentId)?.sessionIds,
  );
  const ownKeys = ownKeysOn(source, appKey);
  const keys = new Set(removal.keys.filter((key) => !ownKeys.has(key)));
  // What the removed computer itself says, so that no other machine can say it is theirs.
  const itsLinks = linkSessionOwners(
    sources.filter((machine) => machine.environmentId === removal.environmentId),
    source.environmentId,
  );
  const sessionIds = access.clientSessions.flatMap((session) => {
    if (session.current || DESKTOP_APP_SESSION_SUBJECTS.includes(session.subject)) return [];
    if (picked.has(session.sessionId)) return [session.sessionId];
    if (session.subject === MCP_CLIENT_SESSION_SUBJECT) {
      const name = linkSessionName(session);
      // A name the user ticked goes, whoever says the link is theirs: any machine can say so.
      const matches =
        itsLinks.has(session.sessionId) || (name !== null && removal.linkNames.includes(name));
      return matches ? [session.sessionId] : [];
    }
    return session.proofKeyThumbprint !== undefined && keys.has(session.proofKeyThumbprint)
      ? [session.sessionId]
      : [];
  });
  return {
    sessionIds,
    connectKeys: (access.connectDevices ?? [])
      .map((device) => device.proofKeyThumbprint)
      .filter((key) => keys.has(key)),
    inviteIds: (access.appInvites ?? [])
      .filter((invite) => invite.environmentId === removal.environmentId)
      .map((invite) => invite.id),
    unlink:
      removal.environmentId !== null &&
      links?.some((link) => link.environmentId === removal.environmentId) === true,
  };
}

/**
 * Records that a machine was checked and is clean. When something was still there, or it was
 * checked for the first time, the removed one may have used it to get back in elsewhere until
 * now, so the machines already done are checked again.
 */
export function afterRemovalCheck(
  removal: MachineRemoval,
  environmentId: EnvironmentId,
  found: boolean,
): MachineRemoval {
  const checked = removal.machines.find((machine) => machine.environmentId === environmentId);
  if (checked === undefined) return removal;
  const reopen = found || checked.state === "waiting";
  return {
    ...removal,
    machines: removal.machines.map((machine) =>
      machine.environmentId === environmentId
        ? { ...machine, state: "clean" as const }
        : reopen && machine.state === "clean"
          ? { ...machine, state: "recheck" as const }
          : machine,
    ),
  };
}

export const isRemovalFinished = (removal: MachineRemoval) =>
  removal.machines.every((machine) => machine.state === "clean");

/** Machines where the removed one may still have access; one being rechecked counts too. */
export const removalWaitsFor = (removal: MachineRemoval) =>
  removal.machines.filter((machine) => machine.state !== "clean");

/**
 * Where a removal goes on. Another device saying that the machine is back may be the removed one
 * itself, through a machine that was off. So that holds only machines already signed out once.
 */
export const removalGoesOn = (removal: MachineRemoval, isTakenBack: boolean) =>
  removal.machines.filter(({ state }) => (isTakenBack ? state === "waiting" : state !== "clean"));

/** What the runner does on a machine, with this client's own sign-in there. */
export interface RemovalOps {
  /** The key this app signs with, so that it never signs itself out. */
  readonly appKey: () => Promise<string | null>;
  /** Every machine's lists as they are now, read again for `environmentId`. */
  readonly read: (environmentId: EnvironmentId) => Promise<ReadonlyArray<MachineSource>>;
  /** Cancels every unspent code there. Which machine asked for one is not known. */
  readonly cancelCodes: (environmentId: EnvironmentId) => Promise<void>;
  /** So nothing links it again by itself. */
  readonly refuseAutoLink: (environmentId: EnvironmentId, removed: EnvironmentId) => Promise<void>;
  readonly askBeforeConnect: (environmentId: EnvironmentId) => Promise<void>;
  readonly unlink: (environmentId: EnvironmentId, removed: EnvironmentId) => Promise<void>;
  readonly revokeSession: (environmentId: EnvironmentId, sessionId: AuthSessionId) => Promise<void>;
  readonly revokeConnectKey: (environmentId: EnvironmentId, key: string) => Promise<void>;
  readonly revokeInvite: (environmentId: EnvironmentId, id: string) => Promise<void>;
}

const REMOVAL_PASSES = 3;

/**
 * Signs the removed one out on one machine and reads that machine's lists again until they show
 * nothing of it. `clean` is only ever what the machine itself then says.
 */
export async function runRemovalOn(
  removal: MachineRemoval,
  environmentId: EnvironmentId,
  ops: RemovalOps,
): Promise<{ readonly clean: boolean; readonly found: boolean }> {
  let found = false;
  const appKey = await ops.appKey();
  if (removal.environmentId !== null)
    await ops.refuseAutoLink(environmentId, removal.environmentId);
  if (removal.askConnect) await ops.askBeforeConnect(environmentId);
  // First, so no code of its own can bring it back after its sign-ins end.
  await ops.cancelCodes(environmentId);
  for (let pass = 0; pass < REMOVAL_PASSES; pass += 1) {
    const sources = await ops.read(environmentId);
    const source = sources.find((machine) => machine.environmentId === environmentId);
    const work = source === undefined ? null : removalWork(removal, source, sources, appKey);
    if (work === null) return { clean: false, found };
    if (isRemovalWorkDone(work)) return { clean: true, found };
    found = true;
    // The link goes last: unlinking ends our own sign-in on the removed machine.
    for (const id of work.inviteIds) await ops.revokeInvite(environmentId, id);
    for (const id of work.sessionIds) await ops.revokeSession(environmentId, id);
    for (const key of work.connectKeys) await ops.revokeConnectKey(environmentId, key);
    if (work.unlink && removal.environmentId !== null) {
      await ops.unlink(environmentId, removal.environmentId);
    }
  }
  return { clean: false, found };
}
