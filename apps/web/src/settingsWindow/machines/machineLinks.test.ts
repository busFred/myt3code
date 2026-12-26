import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { NEVER_EXPIRES_AT_MILLIS } from "@t3tools/contracts/auth";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { at, env, link } from "./fixtures.testkit";
import {
  firstTicks,
  isTicked,
  linkedOutcome,
  type LinkMachine,
  type LinkPairOutcome,
  linkPairKey,
  openLinksOf,
  planLinks,
  runLinkPlan,
} from "./machineLinks";

const never = DateTime.makeUnsafe(NEVER_EXPIRES_AT_MILLIS);
const machine = (name: string, over: Partial<LinkMachine> = {}): LinkMachine => ({
  environmentId: env(name),
  label: name,
  online: true,
  full: true,
  limited: false,
  canLink: true,
  urls: [`https://${name}.example.ts.net`],
  allUrls: [],
  links: [],
  ...over,
});
const plan = (
  machines: ReadonlyArray<LinkMachine>,
  over: Partial<Parameters<typeof planLinks>[0]> = {},
) =>
  Object.fromEntries(
    planLinks({
      machines,
      chosen: new Set(machines.map((entry) => entry.environmentId)),
      removing: new Set(),
      ...over,
    }).map((step) => [linkPairKey(step), step.action === "none" ? step.blocked : step.action]),
  );

describe("planLinks", () => {
  it("links both ways, keeps a link that would end, and leaves finished ones alone", () => {
    expect(
      plan([
        machine("a", { links: [link("b", { expiresAt: never }), link("c")] }),
        machine("b"),
        machine("c", { links: [link("a", { status: "expired" })] }),
      ]),
    ).toEqual({ "a>c": "keep", "b>a": "link", "b>c": "link", "c>a": "link", "c>b": "link" });
  });

  it("never widens a limited link, not even one that ended", () => {
    expect(
      plan([
        machine("a", { links: [link("b", { access: "read-only", status: "expired" })] }),
        machine("b", { links: [link("a", { access: "auto" })] }),
      ]),
    ).toEqual({ "a>b": "limited", "b>a": "limited" });
  });

  it("leaves out a machine being removed and one the user did not pick", () => {
    const machines = [machine("a"), machine("b"), machine("gone"), machine("shared")];
    expect(
      Object.keys(
        plan(machines, {
          chosen: new Set([env("a"), env("b"), env("gone")]),
          removing: new Set([env("gone")]),
        }),
      ),
    ).toEqual(["a>b", "b>a"]);
  });

  it("says what is in the way", () => {
    const around = { around: env("new") };
    expect(plan([machine("new"), machine("a", { online: false })], around)).toEqual({
      "new>a": "offline",
      "a>new": "offline",
    });
    expect(plan([machine("new"), machine("a", { full: false })], around)["a>new"]).toBe("not_full");
    expect(plan([machine("new"), machine("a", { canLink: false })], around)["new>a"]).toBe(
      "cannot_link",
    );
    expect(plan([machine("new"), machine("a", { urls: [] })], around)).toEqual({
      "new>a": "no_address",
      "a>new": "link",
    });
  });
});

describe("runLinkPlan", () => {
  it("stops linking a machine whose removal starts meanwhile", async () => {
    const removing = new Set<EnvironmentId>();
    const linked: string[] = [];
    const outcomes: Array<[string, LinkPairOutcome["kind"]]> = [];
    await runLinkPlan({
      plan: planLinks({
        machines: [machine("a"), machine("b")],
        chosen: new Set([env("a"), env("b")]),
        removing,
      }),
      link: async (pair) => {
        linked.push(linkPairKey(pair));
        removing.add(env("b"));
        return { kind: "done" };
      },
      keep: async () => ({ kind: "done" }),
      isRemoving: (id) => removing.has(id),
      onOutcome: (pair, outcome) => outcomes.push([linkPairKey(pair), outcome.kind]),
    });
    expect(linked).toEqual(["a>b"]);
    expect(outcomes).toEqual([["a>b", "done"]]);
  });

  it("does not call a kept limited or ended link done", () => {
    expect(linkedOutcome({ access: "read-only", expiresAt: never }, 0).kind).toBe("blocked");
    expect(linkedOutcome({ access: "full-access", expiresAt: at }, at.epochMilliseconds).kind).toBe(
      "failed",
    );
  });
});

it("keeps an open link only while both ends are still the user's", () => {
  const pairs = [
    { from: env("a"), to: env("b") },
    { from: env("a"), to: env("c") },
    { from: env("c"), to: env("a") },
  ];
  expect(openLinksOf(pairs, [env("a"), env("b")])).toEqual([pairs[0]]);
  const same = pairs.slice(0, 1);
  expect(openLinksOf(same, [env("a"), env("b")])).toBe(same);
});

describe("firstTicks", () => {
  const first = (over: Partial<Parameters<typeof firstTicks>[0]>) =>
    firstTicks({
      local: env("local"),
      added: undefined,
      mine: null,
      localList: [],
      isRemoved: () => false,
      ...over,
    });

  it("ticks the app's own machine, one just added and the confirmed ones, and no removed one", () => {
    const over = { added: env("b"), mine: [env("c"), env("x")], localList: [env("d"), env("x")] };
    expect([...first({})]).toEqual(["local"]);
    expect([...first(over)]).toEqual(["local", "b", "c", "x", "d"]);
    expect([...first({ ...over, isRemoved: (id) => id === env("x") })]).toEqual([
      "local",
      "b",
      "c",
      "d",
    ]);
  });

  it("leaves what shows up later unticked until the user ticks it", () => {
    expect(isTicked(first({}), new Map(), env("h"))).toBe(false);
    expect(isTicked(first({}), new Map([["h", true]]), env("h"))).toBe(true);
    expect(isTicked(first({}), new Map([["local", false]]), env("local"))).toBe(false);
  });
});
