import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AuthSessionLifetime } from "@t3tools/contracts/auth";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { peerLinkLifetimeDropped, renewPeerLink } from "./linkExpiry.ts";

const never: AuthSessionLifetime = { _tag: "never" };
const NOT_FOUND = { status: 404 };
const noWait = () => Promise.resolve();
const link = (peerSessionId?: string) => ({
  environmentId: EnvironmentId.make("b"),
  ...(peerSessionId === undefined ? {} : { peerSessionId: AuthSessionId.make(peerSessionId) }),
});

describe("renewPeerLink", () => {
  it("renews the link's session on the machine it reaches, only as a peer link's session", async () => {
    const renewed: Array<string> = [];
    const outcome = await renewPeerLink({
      link: link("link-on-b"),
      lifetime: never,
      ops: {
        renew: (environmentId, input) => {
          renewed.push(
            `${environmentId}:${input.sessionId}:${input.lifetime._tag}:${input.expectedSubject}`,
          );
          return Promise.resolve(Result.succeed({ renewed: true }));
        },
        sleep: noWait,
        refreshSource: () => {
          renewed.push("refresh");
          return Promise.resolve(Result.succeed(undefined));
        },
      },
    });
    // A wrong id cannot reach another kind of session there.
    expect(renewed).toEqual(["b:link-on-b:never:mcp-client", "refresh"]);
    expect(outcome).toEqual({ kind: "done" });
  });

  it("retries telling the linking side in the background, with growing delays", async () => {
    const waits: Array<number> = [];
    let asks = 0;
    let done!: () => void;
    const refreshed = new Promise<void>((resolve) => (done = resolve));
    const outcome = await renewPeerLink({
      link: link("link-on-b"),
      lifetime: never,
      ops: {
        renew: () => Promise.resolve(Result.succeed({ renewed: true })),
        refreshSource: () => {
          asks += 1;
          if (asks === 1) return Promise.reject(new Error("offline"));
          return Promise.resolve(asks === 2 ? Result.fail(NOT_FOUND) : Result.succeed(undefined));
        },
        sleep: (millis) => {
          waits.push(millis);
          return Promise.resolve();
        },
        onSourceRefreshed: done,
      },
    });
    expect(outcome).toEqual({ kind: "done" });
    await refreshed;
    expect(waits).toEqual([2000, 10000]);
    expect(asks).toBe(3);
  });

  it("names what it cannot renew", async () => {
    const calls: Array<string> = [];
    const renew = (result: Result.Result<{ readonly renewed: boolean }, unknown>) => ({
      renew: (environmentId: EnvironmentId) => {
        calls.push(environmentId);
        return Promise.resolve(result);
      },
      isUnsupported: (failure: unknown) => failure === NOT_FOUND,
      sleep: noWait,
      refreshSource: () => Promise.resolve(Result.succeed(undefined)),
    });
    expect(
      await renewPeerLink({
        link: link(),
        lifetime: never,
        ops: renew(Result.succeed({ renewed: true })),
      }),
    ).toEqual({ kind: "failed", failure: "unknown_session" });
    expect(calls).toEqual([]);
    expect(
      await renewPeerLink({
        link: link("gone"),
        lifetime: { _tag: "duration", millis: 1000 },
        ops: renew(Result.succeed({ renewed: false })),
      }),
    ).toEqual({ kind: "failed", failure: "not_found" });
    expect(
      await renewPeerLink({
        link: link("old"),
        lifetime: never,
        ops: renew(Result.fail(NOT_FOUND)),
      }),
    ).toEqual({ kind: "failed", failure: "unsupported" });
    expect(
      await renewPeerLink({
        link: link("x"),
        lifetime: never,
        ops: {
          renew: () => Promise.reject(new Error("offline")),
          sleep: noWait,
          refreshSource: () => Promise.resolve(Result.succeed(undefined)),
        },
      }),
    ).toEqual({ kind: "failed", failure: "other" });
  });
});

describe("peerLinkLifetimeDropped", () => {
  it.each([
    [undefined, undefined, false],
    [never, never, false],
    [never, undefined, true],
    [{ _tag: "duration", millis: 1000 }, undefined, true],
  ] as const)("asked %j, got %j", (requested, minted, dropped) => {
    expect(peerLinkLifetimeDropped(requested, minted)).toBe(dropped);
  });
});
