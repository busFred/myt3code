import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Toolkit } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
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

it.effect.each([
  {
    access: "full-access" as const,
    outcome: "Success",
    values: [
      [true, 20],
      [true, 20],
    ],
  },
  {
    access: "auto" as const,
    outcome: "Failure",
    values: [
      [true, 10],
      [false, 20],
    ],
  },
])("over a link with $access, both machines end with $values", ({ access, outcome, values }) =>
  Effect.gen(function* () {
    const peer = yield* servePeer(
      box,
      McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
    );
    const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
    const here = Context.get(linking, ServerSettings.ServerSettingsService);
    yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    yield* here.updateSettings({
      everywhere: {
        ghqCloneLayout: { value: true, setAt: at(2), base: false },
        laterMessageHoldMinutes: { value: 10, setAt: at(1), base: 5 },
      },
    });
    // The peer's answer must not decide what runs here.
    yield* peer.settings.updateSettings({
      everywhere: {
        laterMessageHoldMinutes: { value: 20, setAt: at(3), base: 5 },
        defaultRuntimeMode: { value: "auto", setAt: at(4), base: "full-access" },
        "defaultProjectScripts@project:github.com/me/app": { value: [], setAt: at(4) },
      },
    });

    const exchanged = yield* EverywhereSync.exchange(box.environmentId).pipe(
      Effect.provide(Layer.merge(Layer.succeedContext(linking), FetchHttpClient.layer)),
      Effect.exit,
    );

    const settled = [yield* here.getSettings, yield* peer.settings.getSettings];
    expect(exchanged._tag).toBe(outcome);
    expect(Object.keys(settled[0]!.everywhere).sort()).toEqual([
      "ghqCloneLayout",
      "laterMessageHoldMinutes",
    ]);
    expect(
      settled.map(({ ghqCloneLayout, laterMessageHoldMinutes }) => [
        ghqCloneLayout,
        laterMessageHoldMinutes,
      ]),
    ).toEqual(values);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
