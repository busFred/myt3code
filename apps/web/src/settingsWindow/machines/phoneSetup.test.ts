import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { at, env, session, source } from "./fixtures.testkit";
import { phoneSignInSince, phoneSteps } from "./phoneSetup";

const phone = (id: string, over: Parameters<typeof session>[1] = {}) =>
  session(id, {
    client: { label: id, deviceType: "mobile" },
    proofKeyThumbprint: "phone-key",
    ...over,
  });

describe("phone setup", () => {
  it("goes on where it stopped, and leaves machines that are off for later", () => {
    const sources = [
      source("a", [phone("old")]),
      source("b", [], { online: false, access: null }),
      source("c", []),
      source("d", []),
    ];
    const steps = (passed: ReadonlyArray<string>) =>
      phoneSteps({ sources, key: "phone-key", passed: new Set(passed.map(env)) }).map(
        ({ step }) => step,
      );
    expect(steps([])).toEqual(["done", "off", "next", "later"]);
    expect(steps(["c"])).toEqual(["done", "off", "done", "next"]);
  });

  it("takes only a phone's sign-in made after the code, not one that was there", () => {
    const code = DateTime.add(at, { minutes: 5 });
    const before = phone("before", { issuedAt: DateTime.subtract(at, { seconds: 1 }) });
    const laptop = session("laptop");
    expect(phoneSignInSince(source("a", [before, laptop]), code)).toBeNull();
    expect(phoneSignInSince(source("a", [before, laptop, phone("now")]), code)?.sessionId).toBe(
      "now",
    );
  });
});
