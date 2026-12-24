import {
  AuthSessionId,
  type EnvironmentId,
  mcpClientScopes,
  NEVER_EXPIRES_AT_MILLIS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { at, env, link, linkSession, source } from "./fixtures.testkit";
import {
  firstTicks,
  isTicked,
  linkedOutcome,
  type LinkMachine,
  type LinkPairOutcome,
  linkPairKey,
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

describe("firstTicks", () => {
  const theirs = (id: string, access: Parameters<typeof mcpClientScopes>[0] = "full-access") => ({
    ...linkSession(id, "h"),
    scopes: mcpClientScopes(access),
    permissions: mcpClientScopes(access),
    expiresAt: never,
  });
  const claims = (id: string) => ({
    links: [link("local", { peerSessionId: AuthSessionId.make(id) })],
  });
  const toH = { links: [link("h")] };
  const bothWays = [source("local", [theirs("s")], toH), source("h", [], claims("s"))];
  const first = (over: Partial<Parameters<typeof firstTicks>[0]>) =>
    firstTicks({
      local: env("local"),
      added: undefined,
      mine: null,
      localList: [],
      sources: [],
      nowMillis: DateTime.toEpochMillis(at),
      ...over,
    });
  const ticked = (over: Partial<Parameters<typeof firstTicks>[0]>) => [...first(over).ticked];

  it("ticks by links only what the app's own machine has full links with, both ways", () => {
    expect([...first({ sources: bothWays }).byLinks]).toEqual(["h"]);
    // What the other machine says of itself, with nothing here that bears it out.
    expect(ticked({ sources: [source("local", [], toH), source("h", [], claims("s"))] })).toEqual([
      "local",
    ]);
    expect(
      ticked({ sources: [source("local", [theirs("s")]), source("h", [], claims("s"))] }),
    ).toEqual(["local"]);
    // One way only: such as a shared server.
    expect(ticked({ sources: [source("local", [theirs("s")], toH), source("h", [])] })).toEqual([
      "local",
    ]);
    expect(
      ticked({
        sources: [source("local", [theirs("s", "auto")], toH), source("h", [], claims("s"))],
      }),
    ).toEqual(["local"]);
  });

  it("ticks beside a machine just added only the app's own and the confirmed ones", () => {
    const added = env("b");
    expect(ticked({ sources: bothWays, added })).toEqual(["local", "b"]);
    expect(ticked({ sources: bothWays, added, localList: [env("c")] })).toEqual([
      "local",
      "b",
      "c",
    ]);
    expect(ticked({ sources: bothWays, added, mine: [env("d")] })).toEqual(["local", "b", "d"]);
  });

  it("ticks no machine the user left out before", () => {
    expect(ticked({ sources: bothWays, mine: [env("local")] })).toEqual(["local"]);
  });

  it("leaves what shows up later unticked until the user ticks it", () => {
    const before = first({ sources: [bothWays[0]!] });
    expect(isTicked(before, new Map(), env("h"))).toBe(false);
    expect(isTicked(before, new Map([["h", true]]), env("h"))).toBe(true);
    expect(isTicked(before, new Map([["local", false]]), env("local"))).toBe(false);
  });
});
