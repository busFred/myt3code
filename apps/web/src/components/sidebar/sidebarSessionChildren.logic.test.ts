import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import { readThreadPreviewState, type ThreadPreviewState } from "../../previewStateStore";
import { makeThreadFixture } from "../../test-fixtures";
import {
  deriveSessionBrowserTabs,
  deriveSessionServers,
  deriveSidebarSessionChildren,
  groupSessionThreads,
  reuseUnchangedLists,
  sameSessionServer,
} from "./sidebarSessionChildren.logic";

it("folds away settled side chats and finished subagents, never one that still waits", () => {
  const child = (id: string, sideChat: boolean, overrides: object = {}) => {
    const thread = makeThreadFixture({
      id: ThreadId.make(id),
      lineage: {
        parentThreadId: ThreadId.make("session"),
        rootThreadId: ThreadId.make("session"),
        relationshipToParent: sideChat ? "fork" : "subagent",
        ...(sideChat ? { sideChat: true } : {}),
      },
    });
    return { ...thread, source: { ...thread.source, ...overrides } };
  };
  const { sideChats, subagents } = groupSessionThreads([
    child("idle-chat", true),
    { ...child("settled-chat", true), settledOverride: "settled" as const },
    child("finished-agent", false),
    child("working-agent", false, { activityRunStatus: "running" }),
    child("asking-agent", false, { pendingRuntimeRequest: { id: "request" } }),
  ]);
  const ids = (threads: readonly { readonly id: string }[]) => threads.map(({ id }) => id);
  expect([ids(sideChats.open), ids(sideChats.settled)]).toEqual([["idle-chat"], ["settled-chat"]]);
  expect([ids(subagents.open), ids(subagents.settled)]).toEqual([
    ["working-agent", "asking-agent"],
    ["finished-agent"],
  ]);
});

describe("deriveSidebarSessionChildren", () => {
  it("groups child kinds under the closest listed session, including linked environments", () => {
    const session = makeThreadFixture({ id: ThreadId.make("session") });
    const sessionRef = scopeThreadRef(session.environmentId, session.id);
    const fork = makeThreadFixture({
      id: ThreadId.make("fork"),
      lineage: {
        parentThreadId: session.id,
        rootThreadId: session.id,
        relationshipToParent: "fork",
      },
    });
    const sideChat = makeThreadFixture({
      id: ThreadId.make("side-chat"),
      lineage: {
        parentThreadId: fork.id,
        rootThreadId: session.id,
        relationshipToParent: null,
        sideChat: true,
      },
    });
    const subagent = makeThreadFixture({
      id: ThreadId.make("subagent"),
      lineage: {
        parentThreadId: sideChat.id,
        rootThreadId: session.id,
        relationshipToParent: "subagent",
      },
    });
    const workflowStep = makeThreadFixture({
      id: ThreadId.make("step"),
      lineage: {
        parentThreadId: ThreadId.make("missing"),
        rootThreadId: session.id,
        relationshipToParent: null,
        workflowStep: true,
      },
    });
    const delegated = makeThreadFixture({
      id: sideChat.id,
      environmentId: EnvironmentId.make("linked"),
      delegatedFrom: { ...sessionRef, title: session.title },
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const archivedChild = makeThreadFixture({
      id: ThreadId.make("archived"),
      lineage: sideChat.lineage,
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    const delegatedKey = scopeThreadRef(delegated.environmentId, delegated.id);
    const { childrenBySession, sessionByChild } = deriveSidebarSessionChildren(
      [session, fork, sideChat, subagent, workflowStep, delegated, archivedChild],
      new Set([threadKey(delegatedKey)]),
    );

    expect(childrenBySession.get(scopedThreadKey(sessionRef))).toEqual([delegated, workflowStep]);
    const forkKey = scopedThreadKey(scopeThreadRef(fork.environmentId, fork.id));
    expect(childrenBySession.get(forkKey)).toEqual([sideChat, subagent]);
    expect(sessionByChild.get(scopedThreadKey(delegatedKey))).toBe(scopedThreadKey(sessionRef));
    expect(sessionByChild.has(forkKey)).toBe(false);
  });
});

describe("deriveSessionServers", () => {
  const environmentId = EnvironmentId.make("env");
  const key = (id: string, environment = environmentId) =>
    scopedThreadKey(scopeThreadRef(environment, ThreadId.make(id)));
  const server = (port: number, terminal: string | null, agent: string | null) => ({
    host: "127.0.0.1",
    port,
    url: `http://localhost:${port}/`,
    processName: "node",
    pid: port,
    terminal: terminal === null ? null : { threadId: ThreadId.make(terminal), terminalId: "t1" },
    agent: agent === null ? null : { threadId: ThreadId.make(agent) },
  });

  it("lists a server once under the session of the chat that started it", () => {
    const sessionByChild = new Map([[key("subagent"), key("session")]]);
    const viaBoth = server(3000, "session", "subagent");
    const viaSubagent = server(3001, null, "subagent");
    const elsewhere = server(3002, "other", null);
    const servers = deriveSessionServers(
      environmentId,
      [viaBoth, viaSubagent, elsewhere],
      sessionByChild,
    );
    expect(servers.get(key("session"))).toEqual([
      { environmentId, ownerThreadId: "session", server: viaBoth },
      { environmentId, ownerThreadId: "subagent", server: viaSubagent },
    ]);
    expect(servers.get(key("other"))?.map((entry) => entry.server)).toEqual([elsewhere]);
  });

  it("keeps a linked machine's server on that machine under a local session", () => {
    const linked = EnvironmentId.make("linked");
    const delegatedChild = key("delegated", linked);
    const remote = server(5173, null, "delegated");
    const servers = deriveSessionServers(
      linked,
      [remote],
      new Map([[delegatedChild, key("session")]]),
    );
    expect(servers.get(key("session"))).toEqual([
      { environmentId: linked, ownerThreadId: "delegated", server: remote },
    ]);
  });

  it("keeps unchanged lists, and the whole map when nothing changed, so rows skip renders", () => {
    const entry = (port: number, thread: string) => ({
      environmentId,
      ownerThreadId: ThreadId.make(thread),
      server: server(port, thread, null),
    });
    const kept = reuseUnchangedLists(
      undefined,
      new Map([
        [key("a"), [entry(3000, "a")]],
        [key("b"), [entry(3001, "b")]],
      ]),
      sameSessionServer,
    );
    const rescanned = new Map([
      [key("a"), [entry(3000, "a")]],
      [key("b"), [entry(3001, "b")]],
    ]);
    expect(reuseUnchangedLists(kept, rescanned, sameSessionServer)).toBe(kept);
    const changed = reuseUnchangedLists(
      kept,
      new Map([
        [key("a"), [entry(3000, "a")]],
        [key("b"), [entry(3005, "b")]],
      ]),
      sameSessionServer,
    );
    expect(changed).not.toBe(kept);
    expect(changed.get(key("a"))).toBe(kept.get(key("a")));
  });
});

describe("deriveSessionBrowserTabs", () => {
  const environmentId = EnvironmentId.make("env");
  const key = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
  const tab = (
    threadId: string,
    tabId: string,
    extra: Partial<PreviewSessionSnapshot> = {},
  ): PreviewSessionSnapshot => ({
    threadId,
    tabId,
    navStatus: { _tag: "Success", url: "http://localhost:3000/docs", title: "" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  });
  const state = (...tabs: PreviewSessionSnapshot[]): ThreadPreviewState => ({
    ...readThreadPreviewState(scopeThreadRef(environmentId, ThreadId.make("unused"))),
    sessions: Object.fromEntries(tabs.map((entry) => [entry.tabId, entry])),
  });

  it("lists a side chat's tabs under its session and leaves out an agent's hidden tabs", () => {
    const tabs = deriveSessionBrowserTabs(
      {
        [key("session")]: state(tab("session", "own")),
        [key("side-chat")]: state(
          tab("side-chat", "shown", { runtime: "server", automationOwner: "agent" }),
          tab("side-chat", "hidden", { runtime: "server", reveal: false }),
        ),
      },
      new Map([[key("side-chat"), key("session")]]),
    );
    expect(tabs.get(key("session"))).toEqual([
      {
        ownerKey: key("session"),
        tabId: "own",
        title: "localhost:3000",
        agent: false,
        idle: false,
      },
      {
        ownerKey: key("side-chat"),
        tabId: "shown",
        title: "localhost:3000",
        agent: true,
        idle: false,
      },
    ]);
    expect(tabs.has(key("side-chat"))).toBe(false);
  });
});
