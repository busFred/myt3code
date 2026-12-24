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
  linkedOutcome,
  type LinkMachine,
  type LinkPairOutcome,
  linkPairKey,
  planLinks,
  runLinkPlan,
  tickedAtFirst,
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

describe("tickedAtFirst", () => {
  const theirs = (id: string, access: Parameters<typeof mcpClientScopes>[0] = "full-access") => ({
    ...linkSession(id, "h"),
    scopes: mcpClientScopes(access),
    permissions: mcpClientScopes(access),
    expiresAt: never,
  });
  const claims = (id: string) => ({
    links: [link("local", { peerSessionId: AuthSessionId.make(id) })],
  });
  const ticked = (over: Partial<Parameters<typeof tickedAtFirst>[0]>) =>
    tickedAtFirst({
      environmentId: env("h"),
      local: env("local"),
      added: undefined,
      mine: null,
      localList: [],
      sources: [],
      nowMillis: DateTime.toEpochMillis(at),
      ...over,
    });

  it("is only for machines the app's own machine has full links with, both ways", () => {
    const toH = { links: [link("h")] };
    expect(
      ticked({ sources: [source("local", [theirs("s")], toH), source("h", [], claims("s"))] }),
    ).toBe(true);
    // What the other machine says of itself, with nothing here that bears it out.
    expect(ticked({ sources: [source("local", [], toH), source("h", [], claims("s"))] })).toBe(
      false,
    );
    expect(
      ticked({ sources: [source("local", [theirs("s")]), source("h", [], claims("s"))] }),
    ).toBe(false);
    // One way only: such as a shared server.
    expect(ticked({ sources: [source("local", [theirs("s")], toH), source("h", [])] })).toBe(false);
    expect(
      ticked({
        sources: [source("local", [theirs("s", "auto")], toH), source("h", [], claims("s"))],
      }),
    ).toBe(false);
  });

  it("follows the confirmed lists, and never ticks one the user left out", () => {
    const sources = [
      source("local", [theirs("s")], { links: [link("h")] }),
      source("h", [], claims("s")),
    ];
    expect(ticked({ sources, mine: [env("local")] })).toBe(false);
    expect(ticked({ mine: [env("h")] })).toBe(true);
    expect(ticked({ localList: [env("h")] })).toBe(true);
  });
});
