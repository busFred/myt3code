import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import type { EnvironmentId } from "@t3tools/contracts";
import { Toolkit } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EverywhereSync from "./EverywhereSync.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";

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
    return { peer, linking, here };
  });

it.effect.each([
  { access: "full-access" as const, own: [box.environmentId], held: 20, mode: "auto" },
  { access: "full-access" as const, own: [], held: 10, mode: "full-access" },
  { access: "auto" as const, own: [box.environmentId], held: 10, mode: "full-access" },
])("over a link with $access to a machine listed as $own it takes $held", (input) =>
  Effect.gen(function* () {
    const { peer, linking, here } = yield* machines(input.access, input.own);
    yield* EverywhereSync.fetchFrom(box.environmentId).pipe(
      Effect.provide(Layer.merge(Layer.succeedContext(linking), FetchHttpClient.layer)),
      Effect.exit,
    );
    const settled = yield* here.getSettings;
    expect(settled.laterMessageHoldMinutes).toBe(input.held);
    expect(settled.defaultRuntimeMode).toBe(input.mode);
    // Fetching tells the other machine nothing.
    expect((yield* peer.settings.getSettings).laterMessageHoldMinutes).toBe(20);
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
