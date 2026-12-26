import { type AuthSessionState, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type EverywhereSettings, machineEntryKey } from "@t3tools/contracts/everywhereSettings";
import { setRemovedMachine } from "@t3tools/shared/everywhereMachines";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../lib/storage";
import {
  everywhereEntriesAtom,
  everywhereLoadedAtom,
} from "../settingsWindow/everywhere/copyAtoms";
import { everywhereMachinesAtom } from "../settingsWindow/everywhere/everywhereStore";
import {
  listToFollowAtom,
  ownListChangeFor,
  ownListsReadyAtom,
} from "../settingsWindow/machines/machinesState";
import {
  markAsked,
  mineStore,
  ownListChangesStore,
} from "../settingsWindow/machines/machinesStore";
import { mineQuestionAtom, settingsStayHereAtom } from "../settingsWindow/machines/otherMachines";
import { countsAsMine, isOwnMachine, lookAround } from "./ownMachines";
import { environmentPresentations } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";

const [local, a, x] = ["local", "a", "x"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];

const now = Date.parse("2026-12-24T12:00:00.000Z");
beforeEach(() => {
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      localStorage: createMemoryStorage(),
      location: { hostname: "localhost" },
    }),
  );
  mineStore.update(() => [local, a, x]);
  ownListChangesStore.update(() => ({ [a]: { add: [], drop: [x] } }));
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("counts only the app's own machine as the user's until they confirmed a list", () => {
  const mine = (list: ReadonlyArray<EnvironmentId> | null, isDesktopApp = false) =>
    [local, a].filter((environmentId) =>
      countsAsMine({ environmentId, local, isDesktopApp, mine: list }),
    );
  expect(mine(null)).toEqual([local]);
  expect(mine([local, a])).toEqual([local, a]);
  expect(mine([a])).toEqual([a]);
  expect(mine([a], true)).toEqual([local, a]);
});

/** An app that confirmed all three; `published` is what connected machines hold, by id. */
function app(input: {
  readonly published: Readonly<Record<string, EverywhereSettings>>;
  readonly connecting?: ReadonlyArray<EnvironmentId>;
  readonly switchedOff?: ReadonlyArray<EnvironmentId>;
  readonly own?: EverywhereSettings;
  readonly scopes?: AuthSessionState["scopes"];
  /** What the app's own computer holds as the user's machines. */
  readonly held?: ReadonlyArray<EnvironmentId>;
}) {
  const machine = (phase: string, enabled = true) => ({
    connection: { phase },
    entry: { enabled, target: { label: "name" } },
    serverConfig: { environment: { capabilities: {} }, settings: {} },
  });
  const presentations = new Map([
    ...Object.keys(input.published).map((id) => [id, machine("connected")] as const),
    ...(input.switchedOff ?? []).map((id) => [id, machine("available", false)] as const),
    ...(input.connecting ?? []).map((id) => [id, machine("connecting")] as const),
  ]);
  const session = { authenticated: true, scopes: input.scopes ?? AuthStandardClientScopes };
  const values: Array<readonly [Atom.Atom<unknown>, unknown]> = [];
  const set = (atom: Atom.Atom<unknown>, value: unknown) => values.push([atom, value]);
  set(localEnvironmentIdAtom, local);
  set(everywhereLoadedAtom, true);
  set(everywhereEntriesAtom, input.own ?? {});
  set(environmentPresentations.presentationsAtom, presentations);
  for (const [id, everywhere] of Object.entries(input.published)) {
    const environmentId = EnvironmentId.make(id);
    set(environmentPresentations.presentationAtom(environmentId), machine("connected"));
    set(environmentSession.sessionStateAtom(environmentId), AsyncResult.success(session));
    set(serverEnvironment.configValueAtom(environmentId), {
      environment: { capabilities: { ownMachines: true } },
      settings: { everywhere, ownMachines: id === local ? (input.held ?? []) : [a] },
    });
  }
  const registry = AtomRegistry.make({ initialValues: values });
  // Kept, or a value read once would be worked out for real the next time.
  for (const [atom] of values) registry.mount(atom);
  return <A>(atom: Atom.Atom<A>) => registry.get(atom);
}

const removed = (id: string, at = now) => setRemovedMachine({}, id, true, at);

it("does not count a machine removed on another device, from the moment one server says so", () => {
  const get = app({ published: { local: {}, a: removed("x"), x: {} } });
  expect(isOwnMachine(x, get)).toBe(false);
  expect(isOwnMachine(a, get)).toBe(true);
});

it("believes no machine about itself, and takes a machine back only by a newer word", () => {
  const taken = removed("x", now - 1000);
  const back = setRemovedMachine(taken, "x", false, now);
  expect(isOwnMachine(x, app({ published: { local: {}, x: back, a: {} }, own: taken }))).toBe(
    false,
  );
  expect(isOwnMachine(x, app({ published: { local: {}, x: {}, a: back }, own: taken }))).toBe(true);
  expect(Object.keys(back)).toEqual([machineEntryKey({ fact: "removed", machineId: "x" })]);
});

it("shares nothing with others while a confirmed machine is still on its way at the start", () => {
  const get = app({ published: { local: {}, x: {} }, connecting: [a] });
  expect(isOwnMachine(x, get)).toBe(false);
  expect(isOwnMachine(local, get)).toBe(true);
  expect(isOwnMachine(x, app({ published: { local: {}, x: {} }, switchedOff: [a] }))).toBe(true);
  // Not even in the list of saved machines yet.
  expect(isOwnMachine(x, app({ published: { local: {}, x: {} } }))).toBe(false);
  expect(isOwnMachine(x, app({ published: { local: {}, a: {}, x: {} } }))).toBe(true);
});

it("looks around until all have answered or had 10 seconds, and again after losing them all", () => {
  const none = { isDone: false, ends: null };
  // Its session is not known yet, so what it says of removals was not read either.
  const first = lookAround(none, ["answered", "connected", "no"], now);
  expect(first).toEqual({ isDone: false, ends: now + 10_000 });
  expect(lookAround(first, ["answered", "answered", "no"], now + 1).isDone).toBe(true);
  // Such as one that is offline, or connecting again after the computer slept.
  expect(lookAround(first, ["answered", "onTheWay"], now + 9_999).isDone).toBe(false);
  const done = lookAround(first, ["answered", "onTheWay"], now + 10_000);
  expect(done.isDone).toBe(true);
  expect(lookAround(done, ["answered", "connected"], now + 20_000)).toBe(done);
  const lost = lookAround(done, ["onTheWay", "onTheWay"], now + 30_000);
  expect(lost).toEqual(none);
  expect(lookAround(lost, ["answered", "onTheWay"], now + 40_000)).toEqual({
    isDone: false,
    ends: now + 50_000,
  });
});

it("writes a waiting list change while other machines are still on their way", () => {
  const get = app({ published: { local: {}, a: {} }, connecting: [x] });
  expect(isOwnMachine(a, get)).toBe(false);
  expect(ownListChangeFor(a, { add: [x], drop: [] }, get).add).toEqual([x]);
  const gone = app({ published: { local: {}, a: {} }, own: removed("a") });
  expect(ownListChangeFor(a, { add: [x], drop: [] }, gone).add).toEqual([]);
});

it("does not drop a machine again that was taken back after the removal", () => {
  const change = { add: [], drop: [], removed: [x] };
  const back = setRemovedMachine(removed("x"), "x", false, now + 1);
  const published = { local: {}, a: {} };
  expect(ownListChangeFor(a, change, app({ published, own: removed("x") })).drop).toEqual([x]);
  expect(ownListChangeFor(a, change, app({ published, own: back })).drop).toEqual([]);
  // Unticked by the user, which no mark takes back.
  expect(ownListChangeFor(a, { add: [], drop: [x] }, app({ published, own: back })).drop).toEqual([
    x,
  ]);
});

it("keeps a list change waiting where the server would hide its list from this app", () => {
  const limited = AuthStandardClientScopes.filter((scope) => scope !== "terminal:operate");
  expect(app({ published: { a: {} }, scopes: limited })(ownListsReadyAtom)).toBe("");
  expect(app({ published: { a: {} } })(ownListsReadyAtom)).toBe("a");
});

it("asks whose machines these are until a list is confirmed, then only about new ones", () => {
  const seen = (...ids: ReadonlyArray<EnvironmentId>) => {
    const get = app({ published: Object.fromEntries(ids.map((id) => [id, {}])) });
    const question = get(mineQuestionAtom);
    return {
      question: Array.isArray(question)
        ? question.map((machine) => machine.environmentId)
        : question,
      stayHere: get(settingsStayHereAtom),
      // What the ⋯ window lists.
      listed: get(everywhereMachinesAtom).map(({ id }) => id),
    };
  };
  mineStore.update(() => null);
  expect(seen(local)).toEqual({ question: null, stayHere: false, listed: [local] });
  expect(seen(local, x)).toEqual({ question: "first", stayHere: true, listed: [local] });
  // "Not now" does not hide that nothing is shared.
  markAsked([x]);
  expect(seen(local, x).question).toBe("first");

  mineStore.update(() => [local]);
  expect(seen(local, x)).toEqual({ question: null, stayHere: true, listed: [local] });
  expect(seen(local, x, a)).toEqual({ question: [a], stayHere: true, listed: [local] });
  mineStore.update(() => [local, a]);
  expect(seen(local, x, a)).toEqual({ question: null, stayHere: false, listed: [local, a] });
});

it("follows only the user's own computer, and not while a change from here waits for it", () => {
  const published = { local: {}, a: {}, x: {} };
  const follow = (input: Partial<Parameters<typeof app>[0]> = {}) =>
    app({ published, held: [a, x], ...input })(listToFollowAtom);
  mineStore.update(() => null);
  // A browser: its page may come from someone else's server.
  expect(follow()).toBe("");
  vi.stubGlobal("window", Object.assign(window, { desktopBridge: {} }));
  expect(follow()).toBe([a, local, x].join("\n"));
  expect(follow({ held: [] })).toBe("");
  expect(follow({ own: removed("x") })).toBe([a, local].join("\n"));
  ownListChangesStore.update(() => ({ [local]: { add: [], drop: [x] } }));
  expect(follow()).toBe("");
});
