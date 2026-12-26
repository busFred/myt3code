import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkName, PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./connection/catalog.ts";
import { BearerConnectionTarget } from "./connection/model.ts";
import {
  createLinkedEnvironmentAutoAdder,
  createPairedMachineLinker,
  linkPairedMachine,
} from "./linkedEnvironmentAutoAdd.ts";

const id = (name: string) => EnvironmentId.make(`environment-${name}`);
const link = (name: string, access: PeerLinkSummary["access"] = "full-access") => ({
  environmentId: id(name),
  label: name,
  access,
  status: "reachable" as PeerLinkSummary["status"],
});
// A link name as `peerLinks.names` returns it: no status, and no access from an older server.
const name = (label: string, access?: PeerLinkName["access"]): PeerLinkName => ({
  environmentId: id(label),
  label,
  ...(access === undefined ? {} : { access }),
});
const readEntries = () => new Map<EnvironmentId, ConnectionCatalogEntry>();
const entry = (name: string, via?: EnvironmentId): ConnectionCatalogEntry => ({
  target: new BearerConnectionTarget({ environmentId: id(name), label: name, connectionId: name }),
  profile: Option.some(
    new BearerConnectionProfile({
      environmentId: id(name),
      label: name,
      connectionId: name,
      httpBaseUrl: "https://example.com",
      wsBaseUrl: "wss://example.com",
      ...(via === undefined ? {} : { autoAddedVia: via }),
    }),
  ),
  enabled: true,
});

function recorder(onConnect?: (label: string) => void) {
  const calls: string[] = [];
  let running = 0;
  let overlapped = false;
  const add = createLinkedEnvironmentAutoAdder(
    async (via, target) => {
      running += 1;
      overlapped ||= running > 1;
      await Promise.resolve();
      calls.push(`${via}>${target.label}`);
      onConnect?.(target.label);
      running -= 1;
      if (target.label === "fail") throw new Error("offline");
      return { type: "connected" };
    },
    async () => undefined,
  );
  return { add, calls, overlapped: () => overlapped };
}

describe("createLinkedEnvironmentAutoAdder", () => {
  it("adds wanted machines one at a time, each link once, and keeps going after a failure", async () => {
    const { add, calls, overlapped } = recorder();
    const isWanted = (environmentId: EnvironmentId) => environmentId !== id("saved");
    await add({
      viaEnvironmentId: id("a"),
      links: [link("a"), link("fail"), link("saved"), link("c")],
      isWanted,
      readEntries,
    });
    add({ viaEnvironmentId: id("a"), links: [link("c")], isWanted, readEntries });
    // The same machine through another environment is a different link, so it is tried too.
    await add({ viaEnvironmentId: id("b"), links: [link("c")], isWanted, readEntries });

    expect(calls).toEqual([`${id("a")}>fail`, `${id("a")}>c`, `${id("b")}>c`]);
    expect(overlapped()).toBe(false);
  });

  it("skips queued machines that stopped being wanted, and tries them again later", async () => {
    let enabled = true;
    const { add, calls } = recorder(() => {
      enabled = false;
    });
    const isWanted = () => enabled;
    await add({
      viaEnvironmentId: id("a"),
      links: [link("first"), link("second")],
      isWanted,
      readEntries,
    });
    expect(calls).toEqual([`${id("a")}>first`]);

    enabled = true;
    await add({ viaEnvironmentId: id("a"), links: [link("second")], isWanted, readEntries });
    expect(calls).toEqual([`${id("a")}>first`, `${id("a")}>second`]);
  });
});

describe("retrying and orphaned machines", () => {
  it("tries a machine again when its link was removed and comes back after a failed attempt", async () => {
    const { add, calls } = recorder();
    const isWanted = () => true;
    await add({ viaEnvironmentId: id("a"), links: [link("fail")], isWanted, readEntries });
    await add({ viaEnvironmentId: id("a"), links: [link("fail")], isWanted, readEntries });
    expect(calls).toEqual([`${id("a")}>fail`]);
    await add({ viaEnvironmentId: id("a"), links: [], isWanted, readEntries });
    await add({ viaEnvironmentId: id("a"), links: [link("fail")], isWanted, readEntries });
    expect(calls).toEqual([`${id("a")}>fail`, `${id("a")}>fail`]);
  });

  it("removes machines added through an environment that left the app, and only those", async () => {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
      [id("kept-via"), entry("kept-via")],
      [id("through-kept"), entry("through-kept", id("kept-via"))],
      [id("through-gone"), entry("through-gone", id("gone"))],
      [id("by-hand"), entry("by-hand")],
    ]);
    const removed: Array<[EnvironmentId, EnvironmentId]> = [];
    const add = createLinkedEnvironmentAutoAdder(
      async () => ({ type: "connected" }),
      async (via, target) => {
        removed.push([via, target]);
        entries.delete(target);
      },
    );
    await add.removeOrphaned(() => entries);
    expect(removed).toEqual([[id("gone"), id("through-gone")]]);
    expect([...entries.keys()]).toEqual([id("kept-via"), id("through-kept"), id("by-hand")]);
  });
});

describe("following full-access links", () => {
  function harness() {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>();
    const revocations: EnvironmentId[] = [];
    const add = createLinkedEnvironmentAutoAdder(
      async (via, target) => {
        entries.set(target.environmentId, entry(target.label, via));
        return { type: "connected" };
      },
      async (_via, target) => {
        revocations.push(target);
        entries.delete(target);
      },
    );
    const check = (links: ReadonlyArray<ReturnType<typeof link> | PeerLinkName>) =>
      add({
        viaEnvironmentId: id("source"),
        links,
        readEntries: () => entries,
        isWanted: (target) => !entries.has(target),
      });
    return { entries, revocations, check };
  }

  it.each([
    ["removed", []],
    ["downgraded", [link("auto", "read-only")]],
  ] as const)("removes an auto-added machine when its link is %s", async (_, links) => {
    const { entries, revocations, check } = harness();
    await check([link("auto")]);
    expect(entries.has(id("auto"))).toBe(true);
    await check(links);
    expect(entries.has(id("auto"))).toBe(false);
    expect(revocations).toEqual([id("auto")]);
  });

  it("checks the originating link even if it changes while pairing is in flight", async () => {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>();
    const { promise: started, resolve: start } = Promise.withResolvers<void>();
    const { promise: finish, resolve: paired } = Promise.withResolvers<void>();
    const add = createLinkedEnvironmentAutoAdder(
      async (via, target) => {
        start();
        await finish;
        entries.set(target.environmentId, entry(target.label, via));
        return { type: "connected" };
      },
      async (_via, target) => {
        entries.delete(target);
      },
    );
    const input = {
      viaEnvironmentId: id("source"),
      readEntries: () => entries,
      isWanted: (target: EnvironmentId) => !entries.has(target),
    };
    const initial = add({ ...input, links: [link("auto")] });
    await started;
    const unlink = add({ ...input, links: [] });
    paired();
    await Promise.all([initial, unlink]);
    expect(entries.has(id("auto"))).toBe(false);
  });

  it("leaves hand-paired machines and machines re-added by hand alone", async () => {
    const { entries, revocations, check } = harness();
    entries.set(id("manual"), entry("manual"));
    await check([link("manual"), link("auto")]);
    await check([]);
    entries.set(id("auto"), entry("auto"));
    await check([]);
    expect([...entries.keys()]).toEqual([id("manual"), id("auto")]);
    expect(revocations).toEqual([id("auto")]);
  });

  it("follows link names by their access, without any probe status", async () => {
    const { entries, revocations, check } = harness();
    await check([name("auto", "full-access")]);
    expect(entries.has(id("auto"))).toBe(true);
    await check([name("auto", "approval-required")]);
    expect(entries.has(id("auto"))).toBe(false);
    expect(revocations).toEqual([id("auto")]);
  });

  it("adds a link whose access is unknown, and never removes a machine for it", async () => {
    const { entries, revocations, check } = harness();
    await check([name("auto")]);
    expect(entries.has(id("auto"))).toBe(true);
    await check([name("auto")]);
    expect(entries.has(id("auto"))).toBe(true);
    expect(revocations).toEqual([]);
  });

  it("keeps a full-access link to an unreachable machine until its link is removed", async () => {
    const entries = new Map([
      [id("offline"), entry("offline", id("source"))],
      [id("other"), entry("other", id("source"))],
    ]);
    const check = createLinkedEnvironmentAutoAdder(
      async () => ({ type: "connected" }),
      async (_, target) => {
        entries.delete(target);
      },
    );
    const input = {
      viaEnvironmentId: id("source"),
      readEntries: () => entries,
      isWanted: () => false,
    };
    await check({ ...input, links: [{ ...link("offline"), status: "unreachable" }] });
    expect([...entries.keys()]).toEqual([id("offline")]);
    await check({ ...input, links: [] });
    expect([...entries.keys()]).toEqual([]);
  });
});

describe("a burst of link updates", () => {
  it("runs only the latest list that waits behind a run in progress", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const connected: string[] = [];
    const add = createLinkedEnvironmentAutoAdder(
      async (_via, target) => {
        if (target.label === "first") await gate;
        connected.push(target.label);
        return { type: "connected" };
      },
      async () => undefined,
    );
    const input = {
      viaEnvironmentId: id("source"),
      readEntries,
      isWanted: () => true,
    };
    const first = add({ ...input, links: [link("first")] });
    // These wait behind the first run; only the last one's list matters.
    const stale = add({ ...input, links: [link("stale")] });
    const latest = add({ ...input, links: [link("first"), link("latest")] });
    open();
    await Promise.all([first, stale, latest]);
    expect(connected).toEqual(["first", "latest"]);
  });

  it("does not hold pairing back while a removal is slow", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const entries = new Map([[id("gone"), entry("gone", id("source"))]]);
    const { promise: paired, resolve: markPaired } = Promise.withResolvers<string>();
    const add = createLinkedEnvironmentAutoAdder(
      async (_via, target) => {
        markPaired(target.label);
        return { type: "connected" };
      },
      async () => gate,
    );
    const input = {
      viaEnvironmentId: id("source"),
      readEntries: () => entries,
      isWanted: () => true,
    };
    const slow = add({ ...input, links: [] });
    const next = add({ ...input, links: [link("new")] });
    // The slow removal still runs, yet pairing for the next list is not held behind it.
    expect(await paired).toBe("new");
    open();
    await Promise.all([slow, next]);
  });
});

describe("createPairedMachineLinker", () => {
  const machine = (label: string) => ({
    environmentId: id(label),
    label,
    urls: ["https://example.com"],
    entry: entry(label),
    capable: true,
    writable: true,
    connected: true,
  });
  it("requires safe active and destination URLs and revokes unused codes", async () => {
    const unsafe = "http://192.168.1.5:3773";
    const safe = "https://target.example.com";
    const calls: string[] = [];
    const input = {
      machine: { ...machine("target"), urls: [unsafe, safe] },
      connectionUrl: safe,
      mint: async () => {
        calls.push("mint");
        return { id: "code-id", credential: "code" };
      },
      link: async ({ url, alternateUrls }: { url: string; alternateUrls?: readonly string[] }) => {
        calls.push(url, ...(alternateUrls ?? []));
        return false;
      },
      revoke: async (id: string) => calls.push(id),
    };
    expect(await linkPairedMachine({ ...input, connectionUrl: unsafe })).toBe(false);
    expect(
      await linkPairedMachine({ ...input, machine: { ...input.machine, urls: [unsafe] } }),
    ).toBe(false);
    expect(calls).toEqual([]);
    expect(await linkPairedMachine(input)).toBe(false);
    expect(calls).toEqual(["mint", safe, "code-id"]);
    expect(await linkPairedMachine({ ...input, link: async () => true })).toBe(true);
    expect(calls).toEqual(["mint", safe, "code-id", "mint"]);
  });

  it("links manual pairings once, leaving existing links and user exclusions alone", async () => {
    const calls: string[] = [];
    const counts: number[] = [];
    const sync = createPairedMachineLinker(
      async (_, target) => {
        calls.push(target.label);
        return true;
      },
      (_, count) => counts.push(count),
    );
    const input = {
      source: id("home"),
      enabled: true,
      machines: [
        machine("home"),
        machine("new"),
        machine("restricted"),
        machine("full"),
        machine("removed"),
        machine("forgotten"),
        machine("saved"),
        { ...machine("automatic"), entry: entry("automatic", id("other")) },
        { ...machine("old"), capable: false },
        { ...machine("limited"), writable: false },
      ],
      links: [link("restricted", "read-only"), link("full")],
      excluded: (target: EnvironmentId) => [id("removed"), id("forgotten")].includes(target),
    };
    await sync({ ...input, enabled: false });
    await sync({ ...input, links: null });
    expect(calls).toEqual([]);
    await Promise.all([sync(input), sync(input)]);
    await sync(input);
    expect(calls).toEqual(["new", "saved"]);
    expect(counts).toEqual([2]);
  });

  it("retries failures only on reconnect and stops queued work when disabled", async () => {
    const calls: string[] = [];
    const input = {
      source: id("home"),
      enabled: true,
      machines: [machine("other")],
      links: [],
      excluded: () => false,
    };
    const sync = createPairedMachineLinker(
      async (_, target) => {
        calls.push(target.label);
        if (calls.length === 2) void sync({ ...input, enabled: false });
        return false;
      },
      () => {},
    );
    await sync(input);
    await sync(input);
    expect(calls).toEqual(["other"]);
    await sync({ ...input, machines: [{ ...machine("other"), connected: false }] });
    await sync({ ...input, machines: [machine("other"), machine("later")] });
    expect(calls).toEqual(["other", "other"]);
  });
});
