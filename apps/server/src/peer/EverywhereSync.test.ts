import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { PeerLink } from "@t3tools/contracts/peerLink";
import { setRemovedMachine } from "@t3tools/shared/everywhereMachines";
import * as Toolkit from "effect/ai/Toolkit";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EverywhereSync from "./EverywhereSync.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop", { everywhereSettings: true });
const box = descriptorOf("environment-box", "Box", { everywhereSettings: true });
const other = descriptorOf("environment-other", "Other", { everywhereSettings: true });
const NoTools = Toolkit.make();
// The test clock starts at 1970.
const at = (second: number) => `1970-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;

/** A machine that answers others and has links of its own. */
const machine = (descriptor: ExecutionEnvironmentDescriptor) =>
  Effect.gen(function* () {
    const http = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
    const served = yield* servePeer(
      descriptor,
      McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
    ).pipe(Effect.provide(http));
    const { auth, changes, settings } = served;
    const linking = yield* Layer.build(
      layerLinkingEnvironment(
        descriptor,
        undefined,
        undefined,
        Layer.succeed(ServerSettings.ServerSettingsService, settings),
      ),
    );
    const links = Context.get(linking, PeerLinks.PeerLinks);
    return {
      served,
      /** Watches for links made to it, as the server does while it runs. */
      watch: EverywhereSync.askWhenLinked.pipe(
        Effect.provideService(SessionStore.SessionStore, served.sessionStore),
        Effect.provideService(EverywhereSync.EverywhereChanges, changes),
        Effect.forkScoped({ startImmediately: true }),
      ),
      /** Waits until it is to ask its other machines. */
      asked: changes.next,
      links,
      auth,
      settings,
      sessions: changes.sessions,
      list: (...others: ReadonlyArray<ExecutionEnvironmentDescriptor>) =>
        settings.updateSettings({ ownMachines: others.map(({ environmentId }) => environmentId) }),
      names: (link: PeerLink) => Ref.set(served.linkBack, Option.some(link)),
      /** What holds here after asking `other`. */
      fetch: (other: ExecutionEnvironmentDescriptor) =>
        EverywhereSync.fetchFrom(other.environmentId).pipe(
          Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth),
          Effect.provideService(EverywhereSync.EverywhereChanges, changes),
          Effect.provide(Layer.merge(Layer.succeedContext(linking), FetchHttpClient.layer)),
          Effect.exit,
          Effect.andThen(settings.getSettings),
          Effect.map(({ laterMessageHoldMinutes, defaultRuntimeMode }) => [
            laterMessageHoldMinutes,
            defaultRuntimeMode,
          ]),
        ),
    };
  });
type Machine = Effect.Success<ReturnType<typeof machine>>;

const link = (from: Machine, to: Machine, access: AuthMcpClientAccess = "full-access") =>
  linkTo(from.links, to.served, access).pipe(Effect.tap(from.names));
const hold = (on: Machine, value: number, second: number) =>
  on.settings.updateSettings({
    everywhere: { laterMessageHoldMinutes: { value, setAt: at(second), base: 5 } },
  });

/** The box has a harmless value and one that gives power, both unknown to the laptop. */
const two = Effect.gen(function* () {
  const here = yield* machine(laptop);
  const there = yield* machine(box);
  yield* hold(there, 20, 3);
  yield* there.settings.updateSettings({
    everywhere: { defaultRuntimeMode: { value: "auto", setAt: at(4), base: "full-access" } },
  });
  return { here, there };
});
const nothing = [5, "full-access"];

it.effect("shares between machines that list each other after one round, and with no other", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    yield* link(here, there);
    yield* link(there, here);
    expect(yield* here.fetch(box)).toEqual(nothing);
    // The box does not list the laptop, so its full link reads nothing.
    yield* here.list(box);
    expect(yield* here.fetch(box)).toEqual(nothing);
    yield* there.fetch(laptop);
    expect(yield* here.fetch(box)).toEqual(nothing);

    yield* there.list(laptop);
    expect(yield* here.fetch(box)).toEqual(nothing);
    yield* there.fetch(laptop);
    expect(yield* here.fetch(box)).toEqual([20, "auto"]);

    // Both restart.
    here.sessions.clear();
    there.sessions.clear();
    yield* hold(there, 25, 5);
    yield* here.fetch(box);
    yield* there.fetch(laptop);
    expect(yield* here.fetch(box)).toEqual([25, "auto"]);

    yield* there.list();
    yield* hold(there, 30, 6);
    expect(yield* here.fetch(box)).toEqual([25, "auto"]);
  }),
);

it.effect("asks once the links are made, also when the lists were there long before", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    yield* here.list(box);
    yield* there.list(laptop);
    yield* here.watch;
    yield* there.watch;
    yield* link(there, here);
    yield* here.asked;
    yield* link(here, there);
    yield* there.asked;
    // Each says it does not know the other yet, which has the other ask in turn.
    yield* there.fetch(laptop);
    yield* here.asked;
    expect(yield* here.fetch(box)).toEqual([20, "auto"]);
  }),
);

it.effect("takes what gives power only from a machine with full access here", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    yield* here.list(box);
    yield* there.list(laptop);
    const { peerSessionId } = yield* link(here, there);
    // The box gives everything, whatever its own link is.
    there.sessions.set(laptop.environmentId, peerSessionId!);
    const withoutPower = [20, "full-access"];
    expect(yield* here.fetch(box)).toEqual(withoutPower);
    const limited = yield* link(there, here, "auto");
    expect(yield* here.fetch(box)).toEqual(withoutPower);
    yield* there.names({ ...limited, peerSessionId: AuthSessionId.make("made-up") });
    expect(yield* here.fetch(box)).toEqual(withoutPower);
    const ended = yield* link(there, here);
    yield* here.auth.revokeSession(ended.peerSessionId!);
    expect(yield* here.fetch(box)).toEqual(withoutPower);
    expect(here.sessions.size).toBe(0);
    yield* link(there, here);
    expect(yield* here.fetch(box)).toEqual([20, "auto"]);
  }),
);

it.effect("believes neither of two machines that name the same link", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    yield* here.list(box, other);
    yield* there.list(laptop);
    const { peerSessionId } = yield* link(here, there);
    there.sessions.set(laptop.environmentId, peerSessionId!);
    const back = yield* link(there, here);
    // The other one got the box's session from the box and named it as its own.
    here.sessions.set(other.environmentId, back.peerSessionId!);
    expect(yield* here.fetch(box)).toEqual([20, "full-access"]);
    // Off the list its word no longer counts.
    yield* here.list(box);
    expect(yield* here.fetch(box)).toEqual([20, "auto"]);
  }),
);

it.effect("neither asks nor answers a machine another one says was removed", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    yield* here.list(box);
    yield* there.list(laptop);
    yield* link(here, there);
    yield* link(there, here);
    yield* here.fetch(box);
    yield* there.fetch(laptop);
    yield* there.settings.updateSettings({
      everywhere: setRemovedMachine({}, laptop.environmentId, true, 0),
    });
    expect(yield* here.fetch(box)).toEqual(nothing);
    yield* there.settings.updateSettings({
      everywhere: setRemovedMachine({}, laptop.environmentId, false, 1),
    });
    yield* here.settings.updateSettings({
      everywhere: setRemovedMachine({}, box.environmentId, true, 0),
    });
    expect(yield* here.fetch(box)).toEqual(nothing);
  }),
);

it.effect("refuses a full link it cannot place, and keeps nothing any link sends", () =>
  Effect.gen(function* () {
    const { here, there } = yield* two;
    const { peerSessionId } = yield* link(here, there);
    const { url, token } = yield* here.links.resolve(box.environmentId);
    const before = (yield* there.settings.getSettings).everywhere;
    const statuses = Effect.forEach(["everywhere", "everywhere-changed"], (route) =>
      HttpClient.execute(
        HttpClientRequest.post(`${url}/api/peer-link/${route}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setBody(
            HttpBody.jsonUnsafe({
              environmentId: laptop.environmentId,
              entries: { laterMessageHoldMinutes: { value: 30, setAt: at(5) } },
            }),
          ),
        ),
      ).pipe(Effect.map(({ status }) => status)),
    ).pipe(Effect.provide(FetchHttpClient.layer));
    expect(yield* statuses).toEqual([403, 403]);
    yield* there.list(laptop);
    // It learns the box's session at most, and can start nothing.
    expect(yield* statuses).toEqual([200, 403]);
    there.sessions.set(laptop.environmentId, peerSessionId!);
    expect(yield* statuses).toEqual([200, 200]);
    expect((yield* there.settings.getSettings).everywhere).toEqual(before);
  }),
);
