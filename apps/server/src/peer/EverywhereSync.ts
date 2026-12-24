import {
  type AuthSessionId,
  canonicalizeJson,
  type EnvironmentId,
  EnvironmentHttpApi,
  managedCapabilityDenial,
  MCP_CLIENT_SESSION_SUBJECT,
  mcpClientScopes,
} from "@t3tools/contracts";
import { isRemovedMachine, withoutOwnWord } from "@t3tools/shared/everywhereMachines";
import {
  everywhereProjectKey,
  isPowerEntry,
  newerEntries,
} from "@t3tools/shared/everywhereSettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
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

/** That another machine said something changed. */
export class EverywhereChanges extends Context.Service<
  EverywhereChanges,
  { readonly told: Effect.Effect<void>; readonly next: Effect.Effect<void> }
>()("t3/peer/EverywhereSync/EverywhereChanges") {}

export const layerChanges = Layer.effect(
  EverywhereChanges,
  Effect.map(Queue.sliding<void>(1), (queue) => ({
    told: Queue.offer(queue, undefined).pipe(Effect.asVoid),
    next: Queue.take(queue),
  })),
);

const acceptsFullLinks = ({ managedPolicy }: ServerSettings.ServerSettingsService["Service"]) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return (
    managedCapabilityDenial(managedPolicy, "linkedEnvironments") === undefined &&
    (maxRuntimeMode === undefined || maxRuntimeMode === "full-access")
  );
};

/**
 * Whether a linking environment may read the values for everywhere, or say that its own changed.
 * A full-access link's agents already run as this machine's user and could read its settings, so
 * this shows them nothing new. The link's session names no machine that could be trusted, so
 * nothing it sends is ever kept.
 */
export const mayAsk = (
  settings: ServerSettings.ServerSettingsService["Service"],
  caller: EnvironmentAuth.McpClientSession,
): boolean => acceptsFullLinks(settings) && caller.peerLink && caller.access === "full-access";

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
    (session) =>
      session.sessionId === sessionId &&
      session.subject === MCP_CLIENT_SESSION_SUBJECT &&
      session.client.label?.startsWith(PeerLinks.LINK_CLIENT_NAME_PREFIX) === true &&
      mcpClientScopes("full-access").every((scope) => session.scopes.includes(scope)),
  );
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

/** Without those another of the user's machines says were removed. */
const readOwnMachines = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const { everywhere, ownMachines } = yield* settings.getSettings;
  return ownMachines.filter((id) => !isRemovedMachine(everywhere, id));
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
  const mayGivePower = yield* hasFullAccessHere(linkSessionId);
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

const tell = Effect.fn("EverywhereSync.tell")(function* (environmentId: EnvironmentId) {
  const peer = yield* connect(environmentId);
  if (peer !== undefined) {
    yield* peer.peerLink
      .everywhereChanged({ headers: peer.headers, payload: {} })
      .pipe(peer.timeout);
  }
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

  yield* refreshProjectKeys.pipe(
    Effect.ignoreCause({ log: true }),
    Effect.andThen(changes.told),
    Effect.repeat(Schedule.spaced(INTERVAL)),
    Effect.forkScoped,
  );
  // What changed here while the others could not be told, such as in the settings file.
  yield* withOwnMachines(tell).pipe(Effect.forkScoped);
});
