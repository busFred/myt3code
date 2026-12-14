import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { deriveSidebarSessionChildren } from "./sidebarSessionChildren.logic";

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
