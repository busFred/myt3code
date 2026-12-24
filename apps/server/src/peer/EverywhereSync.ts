import {
  canonicalizeJson,
  type EnvironmentId,
  EnvironmentHttpApi,
  type EverywhereSettings,
  managedCapabilityDenial,
} from "@t3tools/contracts";
import {
  everywhereProjectKey,
  newerEntries,
  withoutPowerEntries,
} from "@t3tools/shared/everywhereSettings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";

const EverywhereApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** A machine that was off or asleep tells nobody it is back, so its links are asked this often. */
const INTERVAL = Duration.minutes(10);

/**
 * The linked side: takes what the linking environment has newer and answers with what is newer
 * here. Undefined refuses the caller.
 */
export const receive = Effect.fn("EverywhereSync.receive")(function* (
  caller: EnvironmentAuth.McpClientSession,
  incoming: EverywhereSettings,
) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const policy = serverSettings.managedPolicy;
  const maxRuntimeMode = policy?.limits?.maxRuntimeMode;
  // As for client pairing: a full-access link's agents already run as this machine's user and
  // could edit its settings, so this adds no power. Any lower link would gain some.
  if (
    managedCapabilityDenial(policy, "linkedEnvironments") !== undefined ||
    !caller.peerLink ||
    caller.access !== "full-access" ||
    (maxRuntimeMode !== undefined && maxRuntimeMode !== "full-access")
  ) {
    return undefined;
  }
  const { everywhere } = yield* serverSettings.getSettings;
  const newer = newerEntries(incoming, everywhere);
  if (Object.keys(newer).length > 0) yield* serverSettings.updateSettings({ everywhere: newer });
  return newerEntries(everywhere, incoming);
});

/** Brings this environment and one it links to up to date with each other. */
export const exchange = Effect.fn("EverywhereSync.exchange")(function* (
  environmentId: EnvironmentId,
) {
  const links = yield* PeerLinks.PeerLinks;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;
  const peer = yield* links.resolve(environmentId);
  if (peer.capabilities.everywhereSettings !== true) return;
  const api = yield* HttpApiClient.make(EverywhereApi, { baseUrl: peer.url }).pipe(
    // Only the address that answered as the peer may receive the token.
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.transform(httpClient, (response) =>
        Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    ),
  );
  const { everywhere } = yield* serverSettings.getSettings;
  const { entries } = yield* api.peerLink
    .everywhere({
      headers: { authorization: `Bearer ${peer.token}` },
      payload: { entries: everywhere },
    })
    .pipe(Effect.timeout(PeerLinks.probeTimeout(peer.url)));
  // A link gives this side power over the peer, not the peer over this side. A peer with a
  // full-access link of its own delivers these through `receive`.
  const taken = withoutPowerEntries(entries);
  if (Object.keys(taken).length > 0) {
    yield* serverSettings.updateSettings({ everywhere: taken });
  }
});

/** Keeps the settings service told which project here is which project everywhere. */
export const refreshProjectKeys = Effect.gen(function* () {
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

/** Runs for the life of the server. A machine that does not answer is asked again next time. */
export const start = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  // What each link held after its last exchange, so a change it sent is not sent back.
  const agreed = new Map<EnvironmentId, string>();
  const heldHere = serverSettings.getSettings.pipe(
    Effect.map(({ everywhere }) => canonicalizeJson(everywhere)),
  );

  const syncAll = Effect.fnUntraced(function* (onlyChanged: boolean) {
    if (links.disabled !== undefined) return;
    const names = yield* links.names;
    yield* Effect.forEach(
      names.filter((link) => link.access === "full-access"),
      ({ environmentId }) =>
        Effect.gen(function* () {
          if (onlyChanged && agreed.get(environmentId) === (yield* heldHere)) return;
          yield* exchange(environmentId);
          agreed.set(environmentId, yield* heldHere);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("Settings were not exchanged with a linked environment", {
              environmentId,
              cause,
            }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
  });

  const changes = yield* serverSettings.subscribeChanges;
  yield* changes.pipe(
    Stream.map(({ everywhere }) => canonicalizeJson(everywhere)),
    Stream.changes,
    Stream.debounce(Duration.seconds(1)),
    Stream.runForEach(() => syncAll(true).pipe(Effect.ignoreCause({ log: true }))),
    Effect.forkScoped,
  );
  yield* refreshProjectKeys.pipe(
    Effect.ignoreCause({ log: true }),
    Effect.andThen(syncAll(false).pipe(Effect.ignoreCause({ log: true }))),
    Effect.repeat(Schedule.spaced(INTERVAL)),
    Effect.forkScoped,
  );
});
