import type { AuthClientSession } from "@t3tools/contracts/auth";
import { AuthSessionId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { env, link, linkSession, session, source } from "./fixtures.testkit";
import type { MachineSource } from "./machineList";
import {
  afterRemovalCheck,
  isRemovalFinished,
  type MachineRemoval,
  type RemovalOps,
  removalWaitsFor,
  removalWork,
  runRemovalOn,
} from "./machineRemoval";

const removal = (over: Partial<MachineRemoval> = {}): MachineRemoval => ({
  id: "r",
  name: "lost",
  environmentId: env("lost"),
  keys: ["lost-key"],
  linkNames: [],
  askConnect: false,
  startedAt: "2026-12-24T12:00:00.000Z",
  machines: ["a", "b"].map((name) => ({
    environmentId: env(name),
    label: name,
    state: "waiting" as const,
    sessionIds: [],
  })),
  ...over,
});

/** Machines whose lists the ops change as the real servers do. */
function machines(initial: ReadonlyArray<MachineSource>) {
  const byId = new Map(initial.map((machine) => [machine.environmentId, machine]));
  const calls: string[] = [];
  const setSessions = (
    id: EnvironmentId,
    change: (sessions: ReadonlyArray<AuthClientSession>) => ReadonlyArray<AuthClientSession>,
  ) => {
    const machine = byId.get(id)!;
    byId.set(id, {
      ...machine,
      access: { ...machine.access!, clientSessions: change(machine.access!.clientSessions) },
    });
  };
  const ops: RemovalOps = {
    appKey: async () => "app-key",
    read: async () => [...byId.values()],
    cancelCodes: async (id) => void calls.push(`codes ${id}`),
    refuseAutoLink: async (id, removed) => void calls.push(`refuse ${id} ${removed}`),
    askBeforeConnect: async (id) => void calls.push(`ask ${id}`),
    unlink: async (id, removed) => {
      const machine = byId.get(id)!;
      byId.set(id, {
        ...machine,
        links: machine.links!.filter((entry) => entry.environmentId !== removed),
      });
    },
    revokeSession: async (id, sessionId) => {
      calls.push(`revoke ${id} ${sessionId}`);
      setSessions(id, (sessions) => sessions.filter((entry) => entry.sessionId !== sessionId));
    },
    revokeConnectKey: async () => {},
    revokeInvite: async () => {},
  };
  return { byId, calls, ops, setSessions };
}

const lostApp = (id: string) => session(id, { proofKeyThumbprint: "lost-key" });

describe("removalWork", () => {
  it("covers its key and link, and leaves everyone else's sign-ins", () => {
    const sources = [
      source(
        "a",
        [
          lostApp("app"),
          linkSession("its-link", "lost"),
          linkSession("other-link", "lost"),
          session("phone", { proofKeyThumbprint: "phone-key" }),
        ],
        { links: [link("lost"), link("b")] },
      ),
      source("lost", [], {
        links: [link("a", { peerSessionId: AuthSessionId.make("its-link") })],
      }),
      // Another machine that calls itself "lost" too.
      source("b", [], {
        links: [link("a", { peerSessionId: AuthSessionId.make("other-link") })],
      }),
    ];
    expect(removalWork(removal(), sources[0]!, sources, null)).toEqual({
      sessionIds: ["app", "its-link"],
      connectKeys: [],
      inviteIds: [],
      unlink: true,
    });
  });

  it("takes an unclaimed link by its name only when the user ticked that name", () => {
    const sources = [source("a", [linkSession("orphan", "lost")])];
    expect(removalWork(removal(), sources[0]!, sources, null)?.sessionIds).toEqual([]);
    expect(
      removalWork(removal({ linkNames: ["lost"] }), sources[0]!, sources, null)?.sessionIds,
    ).toEqual(["orphan"]);
  });

  it("lets no other machine shield the removed one by what it reports", () => {
    const sources = [
      source("a", [lostApp("app"), linkSession("ticked", "lost"), linkSession("its-link", "x")]),
      source("lost", [], {
        links: [link("a", { peerSessionId: AuthSessionId.make("its-link") })],
      }),
      // Says the removed key is this app's own, and that both links are its.
      source("hostile", [session("h", { current: true, proofKeyThumbprint: "lost-key" })], {
        links: ["ticked", "its-link"].map((id) =>
          link("a", { peerSessionId: AuthSessionId.make(id) }),
        ),
      }),
    ];
    expect(
      removalWork(removal({ linkNames: ["lost"] }), sources[0]!, sources, "app-key")?.sessionIds,
    ).toEqual(["app", "ticked", "its-link"]);
  });

  it("never signs this client out, nor a machine's own desktop app", () => {
    const sources = [
      source("a", [
        session("me", { current: true, proofKeyThumbprint: "reported" }),
        session("me-too", { proofKeyThumbprint: "reported" }),
        session("me-here", { proofKeyThumbprint: "app-key" }),
        session("desktop", { subject: "desktop-bootstrap", proofKeyThumbprint: "lost-key" }),
      ]),
    ];
    const work = removalWork(
      removal({ keys: ["reported", "app-key", "lost-key"] }),
      sources[0]!,
      sources,
      "app-key",
    );
    expect(work?.sessionIds).toEqual([]);
  });

  it("knows nothing while a machine's lists are unknown", () => {
    const off = source("a", [], { access: null });
    expect(removalWork(removal(), off, [off], null)).toBeNull();
  });
});

describe("a removal with one machine off", () => {
  it("stays open until that machine is clean, then looks at the others again", async () => {
    const world = machines([source("a", [lostApp("a1")]), source("b", [lostApp("b1")])]);
    let open = removal();
    const check = async (name: string) => {
      const result = await runRemovalOn(open, env(name), world.ops);
      if (result.clean) open = afterRemovalCheck(open, env(name), result.found);
    };
    // "b" is off: only "a" is done.
    await check("a");
    expect(removalWaitsFor(open).map(({ label }) => label)).toEqual(["b"]);

    // Through "b" it got back into "a" before "b" could be reached.
    world.setSessions(env("a"), (sessions) => [...sessions, lostApp("a2")]);
    await check("b");
    expect(isRemovalFinished(open)).toBe(false);
    expect(removalWaitsFor(open).map(({ label, state }) => [label, state])).toEqual([
      ["a", "recheck"],
    ]);

    await check("a");
    await check("b");
    expect(isRemovalFinished(open)).toBe(true);
    expect(world.calls.filter((call) => call.startsWith("revoke"))).toEqual([
      "revoke a a1",
      "revoke b b1",
      "revoke a a2",
    ]);
  });

  it("signs out a session that a code brought in while the removal ran", async () => {
    const world = machines([source("a", [lostApp("old")])]);
    let redeemed = false;
    const result = await runRemovalOn(removal(), env("a"), {
      ...world.ops,
      revokeSession: async (id, sessionId) => {
        await world.ops.revokeSession(id, sessionId);
        if (redeemed) return;
        redeemed = true;
        world.setSessions(id, (sessions) => [...sessions, lostApp("new")]);
      },
    });
    expect(result).toEqual({ clean: true, found: true });
    expect(world.calls).toEqual(["refuse a lost", "codes a", "revoke a old", "revoke a new"]);
  });

  it("does not call a machine clean that keeps showing the sign-in", async () => {
    const world = machines([source("a", [lostApp("stuck")])]);
    expect(
      await runRemovalOn(removal(), env("a"), { ...world.ops, revokeSession: async () => {} }),
    ).toEqual({ clean: false, found: true });
  });
});
