import { describe, expect, it } from "vite-plus/test";

import { env, link, source } from "./fixtures.testkit";
import { signInAgainThrough } from "./signInAgain";

const through = (over: Partial<Parameters<typeof signInAgainThrough>[0]> = {}) =>
  signInAgainThrough({
    environmentId: env("x"),
    expired: true,
    mine: new Set([env("x"), env("a")]),
    removing: new Set(),
    sources: [source("a", [], { links: [link("x")] })],
    tries: undefined,
    nowMillis: 0,
    ...over,
  });

describe("signInAgainThrough", () => {
  it("asks a machine that links there at full access", () => {
    expect(through()).toBe(env("a"));
    expect(
      through({ sources: [source("a", [], { links: [link("x", { access: "auto" })] })] }),
    ).toBeNull();
  });

  it("never signs in again after a sign-out, to a machine being removed or one not confirmed", () => {
    expect(through({ expired: false })).toBeNull();
    expect(through({ removing: new Set([env("x")]) })).toBeNull();
    expect(through({ removing: new Set([env("a")]) })).toBeNull();
    expect(through({ mine: new Set([env("a")]) })).toBeNull();
  });

  it("waits longer after each failed try", () => {
    const minute = 60_000;
    const tries = (count: number) => ({ count, lastAt: 0 });
    expect(through({ tries: tries(1), nowMillis: 4 * minute })).toBeNull();
    expect(through({ tries: tries(1), nowMillis: 5 * minute })).toBe(env("a"));
    expect(through({ tries: tries(9), nowMillis: 700 * minute })).toBeNull();
    expect(through({ tries: tries(9), nowMillis: 720 * minute })).toBe(env("a"));
  });
});
