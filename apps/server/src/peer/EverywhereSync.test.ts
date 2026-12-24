import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { type AuthMcpClientAccess, AuthSessionId, type EnvironmentId } from "@t3tools/contracts";
import { setRemovedMachine } from "@t3tools/shared/everywhereMachines";
import { Toolkit } from "effect/ai";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EverywhereSync from "./EverywhereSync.ts";
import * as PeerLinks from "./PeerLinks.ts";
import {
  descriptorOf,
  layerEnvironmentAuth,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop", { everywhereSettings: true });
const box = descriptorOf("environment-box", "Box", { everywhereSettings: true });
const NoTools = Toolkit.make();
// The test clock starts at 1970.
const at = (second: number) => `1970-01-01T00:00:0${second}.000Z`;

const machines = (access: "full-access" | "auto", ownMachines: ReadonlyArray<EnvironmentId>) =>
  Effect.gen(function* () {
    const peer = yield* servePeer(
      box,
      McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
    );
    const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
    const here = Context.get(linking, ServerSettings.ServerSettingsService);
    // The sessions here, among them the one of the other machine's own link.
    const auth = yield* Layer.build(layerEnvironmentAuth("t3-everywhere-here-")).pipe(
      Effect.map((context) => Context.get(context, EnvironmentAuth.EnvironmentAuth)),
    );
    yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    yield* here.updateSettings({
      ownMachines,
      everywhere: { laterMessageHoldMinutes: { value: 10, setAt: at(1), base: 5 } },
    });
    yield* peer.settings.updateSettings({
      everywhere: {
        laterMessageHoldMinutes: { value: 20, setAt: at(3), base: 5 },
        defaultRuntimeMode: { value: "auto", setAt: at(4), base: "full-access" },
      },
    });
    const fetch = EverywhereSync.fetchFrom(box.environmentId).pipe(
      Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth),
      Effect.provide(Layer.merge(Layer.succeedContext(linking), FetchHttpClient.layer)),
      Effect.exit,
      Effect.andThen(here.getSettings),
      Effect.map(({ laterMessageHoldMinutes, defaultRuntimeMode }) => [
        laterMessageHoldMinutes,
        defaultRuntimeMode,
      ]),
    );
    /** The other machine links back, and names that link's session or another. */
    const linkBack = (level: AuthMcpClientAccess, named?: string) =>
      auth
        .issueMcpClientSession({
          label: `${PeerLinks.LINK_CLIENT_NAME_PREFIX}Box`,
          access: level,
          peerLink: true,
          client: { deviceType: "bot" },
        })
        .pipe(
          Effect.tap(({ sessionId }) =>
            Ref.set(
              peer.linkBack,
              Option.some({
                environmentId: laptop.environmentId,
                label: "Laptop",
                urls: [],
                access: "full-access",
                linkedAt: DateTime.makeUnsafe(0),
                expiresAt: DateTime.makeUnsafe(0),
                lastReachedAt: null,
                lastError: null,
                peerSessionId: named === undefined ? sessionId : AuthSessionId.make(named),
              }),
            ),
          ),
        );
    return { peer, linking, here, auth, fetch, linkBack };
  });

it.effect.each([
  { access: "full-access" as const, own: [box.environmentId], held: 20 },
  { access: "full-access" as const, own: [], held: 10 },
  { access: "auto" as const, own: [box.environmentId], held: 10 },
])("over a link with $access to a machine listed as $own it takes $held", (input) =>
  Effect.gen(function* () {
    const { peer, fetch, linkBack } = yield* machines(input.access, input.own);
    yield* linkBack("full-access");
    expect(yield* fetch).toEqual([input.held, input.held === 20 ? "auto" : "full-access"]);
    // Fetching tells the other machine nothing.
    expect((yield* peer.settings.getSettings).laterMessageHoldMinutes).toBe(20);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("takes what gives power only from a machine with full access here", () =>
  Effect.gen(function* () {
    const { auth, fetch, linkBack } = yield* machines("full-access", [box.environmentId]);
    const withoutPower = [20, "full-access"];
    expect(yield* fetch).toEqual(withoutPower);
    yield* linkBack("auto");
    expect(yield* fetch).toEqual(withoutPower);
    yield* linkBack("full-access", "made-up");
    expect(yield* fetch).toEqual(withoutPower);
    const { sessionId } = yield* linkBack("full-access");
    yield* auth.revokeSession(sessionId);
    expect(yield* fetch).toEqual(withoutPower);
    yield* linkBack("full-access");
    expect(yield* fetch).toEqual([20, "auto"]);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("does not ask a machine another one says was removed", () =>
  Effect.gen(function* () {
    const { here, fetch } = yield* machines("full-access", [box.environmentId]);
    yield* here.updateSettings({ everywhere: setRemovedMachine({}, box.environmentId, true, 0) });
    expect(yield* fetch).toEqual([10, "full-access"]);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps nothing a linking machine sends, also with a full link", () =>
  Effect.gen(function* () {
    const { peer, linking } = yield* machines("full-access", []);
    const { url, token } = yield* Context.get(linking, PeerLinks.PeerLinks).resolve(
      box.environmentId,
    );
    const before = yield* peer.settings.getSettings;
    const entries = {
      laterMessageHoldMinutes: { value: 30, setAt: at(5) },
      "client.wordWrap": { value: true, setAt: at(5) },
    };
    const statuses = yield* Effect.forEach(["everywhere", "everywhere-changed"], (route) =>
      HttpClient.execute(
        HttpClientRequest.post(`${url}/api/peer-link/${route}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setBody(HttpBody.jsonUnsafe({ entries })),
        ),
      ).pipe(Effect.map(({ status }) => status)),
    ).pipe(Effect.provide(FetchHttpClient.layer));
    expect(statuses).toEqual([200, 200]);
    expect(yield* peer.settings.getSettings).toEqual(before);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
