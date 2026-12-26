import {
  type AuthClientSession,
  MCP_CLIENT_SESSION_SUBJECT,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import { isRemovedMachine, withoutOwnWord } from "@t3tools/shared/everywhereMachines";
import {
  everywhereProjectKey,
  isPowerEntry,
  newerEntries,
} from "@t3tools/shared/everywhereSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";

const EverywhereApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** A machine that was off or asleep tells nobody it is back, so the others are asked this often. */
const INTERVAL = Duration.minutes(10);
/** Changes and calls that come together count as one. */
const SETTLE = Duration.seconds(1);
/** Between two rounds of fetching, however often another machine says that something changed. */
const REST = Duration.seconds(5);

/** What this server hears from the user's other machines while it runs. */
export class EverywhereChanges extends Context.Service<
  EverywhereChanges,
  {
    /** Asks for a round of fetching. */
    readonly told: Effect.Effect<void>;
    readonly next: Effect.Effect<void>;
    /**
     * The session each of them has here for its link, as it named it over this side's own link.
     * Without that, a session here only carries a name its maker chose.
     */
    readonly sessions: Map<EnvironmentId, AuthSessionId>;
  }
>()("t3/peer/EverywhereSync/EverywhereChanges") {}

export const layerChanges = Layer.effect(
  EverywhereChanges,
  Effect.map(Queue.sliding<void>(1), (queue) => ({
    told: Queue.offer(queue, undefined).pipe(Effect.asVoid),
    next: Queue.take(queue),
    sessions: new Map<EnvironmentId, AuthSessionId>(),
  })),
);

const acceptsFullLinks = ({ managedPolicy }: ServerSettings.ServerSettingsService["Service"]) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return (
    managedCapabilityDenial(managedPolicy, "linkedEnvironments") === undefined &&
    (maxRuntimeMode === undefined || maxRuntimeMode === "full-access")
  );
};

const isFullLinkSession = (
  session: Pick<AuthClientSession, "subject" | "client" | "scopes">,
): boolean =>
  session.subject === MCP_CLIENT_SESSION_SUBJECT &&
  session.client.label?.startsWith(PeerLinks.LINK_CLIENT_NAME_PREFIX) === true &&
  mcpClientScopes("full-access").every((scope) => session.scopes.includes(scope));

/**
 * Whether the machine that names `sessionId` as its link's session has full access here, by this
 * machine's own list of sessions. Its ids are random, so only the link's owner can name one.
 */
const hasFullAccessHere = Effect.fn("EverywhereSync.hasFullAccessHere")(function* (
  sessionId: AuthSessionId | undefined,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  if (sessionId === undefined || !acceptsFullLinks(settings)) return false;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return (yield* auth.listSessions()).some(
    (session) => session.sessionId === sessionId && isFullLinkSession(session),
  );
});

/** Without those another of the user's machines says were removed. */
const readOwnMachines = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const { everywhere, ownMachines } = yield* settings.getSettings;
  return ownMachines.filter((id) => !isRemovedMachine(everywhere, id));
});

/**
 * Which of the user's machines a session here belongs to. When two name the same one, either may
 * have learned the other's id, so neither is believed.
 */
const ownerOf = Effect.fnUntraced(function* (sessionId: AuthSessionId) {
  const { sessions } = yield* EverywhereChanges;
  const naming = (yield* readOwnMachines).filter((id) => sessions.get(id) === sessionId);
  return naming.length === 1 ? naming[0] : undefined;
});

const isFullLink = (caller: EnvironmentAuth.McpClientSession) =>
  ServerSettings.ServerSettingsService.pipe(
    Effect.map(
      (settings) =>
        acceptsFullLinks(settings) && caller.peerLink && caller.access === "full-access",
    ),
  );

/**
 * The values for everywhere, for a link of one of the user's own machines; undefined refuses.
 * `asker` is only the caller's word. Until this side has asked that machine for its session, the
 * answer holds no entries, only what it needs to know this side by, and this side asks at once.
 */
export const answer = Effect.fn("EverywhereSync.answer")(function* (
  caller: EnvironmentAuth.McpClientSession,
  asker: EnvironmentId | undefined,
) {
  if (asker === undefined || !(yield* isFullLink(caller))) return undefined;
  if (!(yield* readOwnMachines).includes(asker)) return undefined;
  const links = yield* PeerLinks.PeerLinks;
  const { told } = yield* EverywhereChanges;
  const link = Option.getOrUndefined(
    yield* links.get(asker).pipe(Effect.orElseSucceed(() => Option.none())),
  );
  const isProven = (yield* ownerOf(caller.sessionId)) === asker;
  // Without a full link there, asking would not prove it either.
  if (!isProven && link?.access === "full-access") yield* told;
  const settings = yield* ServerSettings.ServerSettingsService;
  return {
    entries: isProven ? (yield* settings.getSettings).everywhere : {},
    ...(link?.peerSessionId === undefined ? {} : { linkSessionId: link.peerSessionId }),
  };
});

/** Takes the word of one of the user's own machines that something changed there. */
export const hear = Effect.fn("EverywhereSync.hear")(function* (
  caller: EnvironmentAuth.McpClientSession,
) {
  const { told } = yield* EverywhereChanges;
  if ((yield* ownerOf(caller.sessionId)) === undefined || !(yield* isFullLink(caller))) {
    return false;
  }
  yield* told;
  return true;
});

const connect = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const peer = yield* links.resolve(environmentId);
  if (peer.capabilities.everywhereSettings !== true) return undefined;
  const api = yield* HttpApiClient.make(EverywhereApi, { baseUrl: peer.url }).pipe(
    // Only the address that answered as the peer may receive the token.
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.transform(httpClient, (response) =>
        Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    ),
  );
  return {
    peerLink: api.peerLink,
    headers: { authorization: `Bearer ${peer.token}` },
    timeout: Effect.timeout(PeerLinks.probeTimeout(peer.url)),
  };
});

const tell = Effect.fn("EverywhereSync.tell")(function* (environmentId: EnvironmentId) {
  const peer = yield* connect(environmentId);
  if (peer !== undefined) {
    yield* peer.peerLink
      .everywhereChanged({ headers: peer.headers, payload: {} })
      .pipe(peer.timeout);
  }
});

/**
 * Takes what one of the user's own machines has newer. Over this side's link the other machine is
 * proven, unlike the caller of a link made there. What gives power it takes only from one that has
 * full access here anyway.
 */
export const fetchFrom = Effect.fn("EverywhereSync.fetchFrom")(function* (
  environmentId: EnvironmentId,
) {
  if (!(yield* readOwnMachines).includes(environmentId)) return;
  const peer = yield* connect(environmentId);
  if (peer === undefined) return;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const { entries, linkSessionId } = yield* peer.peerLink
    .everywhere({
      headers: peer.headers,
      payload: { environmentId: yield* environment.getEnvironmentId },
    })
    .pipe(peer.timeout);
  const isLinkedHere = yield* hasFullAccessHere(linkSessionId);
  const { sessions } = yield* EverywhereChanges;
  if (linkSessionId === undefined || !isLinkedHere) sessions.delete(environmentId);
  else if (sessions.get(environmentId) !== linkSessionId) {
    sessions.set(environmentId, linkSessionId);
    // It may have asked before this side knew it.
    yield* tell(environmentId).pipe(Effect.ignoreCause({ log: "Debug" }));
  }
  const mayGivePower =
    linkSessionId !== undefined && (yield* ownerOf(linkSessionId)) === environmentId;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { everywhere } = yield* settings.getSettings;
  const newer = Object.fromEntries(
    Object.entries(newerEntries(withoutOwnWord(entries, environmentId), everywhere)).filter(
      ([key]) => mayGivePower || !isPowerEntry(key),
    ),
  );
  // It may have been removed while it answered.
  if (Object.keys(newer).length === 0 || !(yield* readOwnMachines).includes(environmentId)) return;
  yield* settings.updateSettings({ everywhere: newer });
});

/** Keeps the settings service told which project here is which project everywhere. */
const refreshProjectKeys = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const keys = yield* Effect.forEach(
    yield* projects.list(),
    (project) =>
      identities
        .resolve(project.workspaceRoot)
        .pipe(
          Effect.map(
            (repositoryIdentity) =>
              [
                project.projectId,
                everywhereProjectKey({ ...project, repositoryIdentity }),
              ] as const,
          ),
        ),
    { concurrency: 4 },
  );
  yield* serverSettings.setProjectKeys(keys);
}).pipe(Effect.withSpan("EverywhereSync.refreshProjectKeys"));

/** Each of the user's own machines this one has a full link to. One that is off comes later. */
const withOwnMachines = Effect.fn("EverywhereSync.withOwnMachines")(
  function* <E, R>(use: (environmentId: EnvironmentId) => Effect.Effect<void, E, R>) {
    const links = yield* PeerLinks.PeerLinks;
    if (links.disabled !== undefined) return;
    const ownMachines = yield* readOwnMachines;
    const names = ownMachines.length === 0 ? [] : yield* links.names;
    yield* Effect.forEach(
      names.filter(
        (link) => link.access === "full-access" && ownMachines.includes(link.environmentId),
      ),
      ({ environmentId }) =>
        use(environmentId).pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("Settings were not kept the same with a linked environment", {
              environmentId,
              cause,
            }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
  },
  Effect.ignoreCause({ log: true }),
);

/**
 * Asks for a round when a machine makes a full link to this one: until then neither could know the
 * other's session. A link of this side's own may be made by the command line, in another process;
 * the machine it leads to sees it here all the same.
 */
export const askWhenLinked = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;
  const { told } = yield* EverywhereChanges;
  const startedAt = yield* DateTime.now;
  const seen = new Set<AuthSessionId>();
  yield* sessions.streamChanges.pipe(
    Stream.runForEach((change) => {
      if (change.type !== "clientUpserted") return Effect.void;
      const { clientSession: session } = change;
      // Using or renewing a link says the same thing again.
      if (seen.has(session.sessionId) || DateTime.isLessThan(session.issuedAt, startedAt)) {
        return Effect.void;
      }
      seen.add(session.sessionId);
      return isFullLinkSession(session) ? told : Effect.void;
    }),
  );
});

/** Runs for the life of the server. */
export const start = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* EverywhereChanges;

  yield* changes.next.pipe(
    Effect.andThen(Effect.sleep(SETTLE)),
    Effect.andThen(withOwnMachines(fetchFrom)),
    Effect.andThen(Effect.sleep(REST)),
    Effect.forever,
    Effect.forkScoped,
  );

  const updates = yield* serverSettings.subscribeChanges;
  yield* updates.pipe(
    Stream.map(({ everywhere, ownMachines }) => ({
      ownMachines: canonicalizeJson(ownMachines),
      all: canonicalizeJson([everywhere, ownMachines]),
    })),
    Stream.changesWith((left, right) => left.all === right.all),
    Stream.debounce(SETTLE),
    Stream.mapAccum(
      () => "",
      (before, { ownMachines }) => [ownMachines, [ownMachines !== before]] as const,
    ),
    // A machine just added has something to give, too.
    Stream.runForEach((newMachines) =>
      (newMachines ? changes.told : Effect.void).pipe(Effect.andThen(withOwnMachines(tell))),
    ),
    Effect.forkScoped,
  );

  yield* askWhenLinked.pipe(Effect.forkScoped);

  yield* refreshProjectKeys.pipe(
    Effect.ignoreCause({ log: true }),
    Effect.andThen(changes.told),
    Effect.repeat(Schedule.spaced(INTERVAL)),
    Effect.forkScoped,
  );
  // What changed here while the others could not be told, such as in the settings file.
  yield* withOwnMachines(tell).pipe(Effect.forkScoped);
});
