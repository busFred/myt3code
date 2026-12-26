import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { chatsNeedingYou, listNeedsYou } from "./needsYou.logic";

const thread = (id: string, overrides: object = {}): EnvironmentThreadShell => ({
  ...makeThreadFixture({ id } as never),
  ...overrides,
});
const asking = (id: string, minute: number, blocking?: boolean) => {
  const base = thread(id);
  const createdAt = DateTime.makeUnsafe(Date.UTC(2026, 11, 24, 12, minute));
  return thread(id, {
    hasPendingUserInput: true,
    runtime: { status: "running" },
    source: {
      ...base.source,
      pendingRuntimeRequest: { id: "request", kind: "user_input", createdAt, blocking },
    },
  });
};
const keyOf = (of: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(of.environmentId, of.id));

it("lists sessions that stand still before those that go on, the longest wait first", () => {
  const parent = thread("parent", { pendingSubagentRequest: "user_input" });
  const owner = thread("owner");
  const child = asking("child", 5);
  const listed = listNeedsYou({
    threads: [
      asking("goes-on", 1, false),
      asking("new", 30),
      thread("guest", { pendingGuestMessageCount: 1 }),
      owner,
      thread("limited", { runtime: { status: "failed", lastErrorClass: "usage_limit" } }),
      asking("old", 10),
      parent,
    ],
    sectionThreadsOf: (key) =>
      key === keyOf(owner) ? [asking("beside", 2, false), asking("member", 20)] : [],
    childrenOf: (key) => (key === keyOf(parent) ? [child] : []),
  });
  expect(listed.map((entry) => `${entry.thread.id} ${entry.kind}`)).toEqual([
    "parent input",
    "old input",
    "owner input",
    "new input",
    "guest request",
    "goes-on beside",
  ]);
});

it("marks the tab of each open chat that asks, and of the session whose section asks", () => {
  const now = "2026-12-24T12:00:00.000Z";
  const inSection = (of: EnvironmentThreadShell, tag: string) => ({
    ...of,
    source: { ...of.source, tags: [tag] },
  });
  const owner = inSection(thread("owner"), "section:release");
  const member = inSection(asking("member", 1), "section:release/Reviews");
  const settled = thread("settled", { hasPendingUserInput: true, settledOverride: "settled" });
  const beside = asking("beside", 2, false);
  const marks = (threads: readonly EnvironmentThreadShell[]) =>
    [...chatsNeedingYou(threads, now)].toSorted(([a], [b]) => a.localeCompare(b));
  expect(marks([owner, member, settled, beside, thread("calm")])).toEqual([
    [keyOf(beside), "beside"],
    [keyOf(member), "input"],
    [keyOf(owner), "input"],
  ]);
  expect(marks([owner, thread("member")])).toEqual([]);
});
