import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import { MAX_WORKSPACE_THREADS } from "@t3tools/shared/workspaces";
import { type M, msg } from "gt-react";

import type { ThreadActionMenuId } from "../components/threadActionMenu.logic";
import { toastManager } from "../components/ui/toast";
import { readProjects, readThreadShell } from "../state/entities";
import { threadPopoutsSupported } from "../threadPopoutStore";
import { editWorkspace, readWorkspace, readWorkspaces, workspacesHaveRoom } from "./data";
import type { WorkspaceChange, WorkspaceId } from "./types";

/** Separate windows need the desktop app, and a workspace is one. */
export const workspacesOffered = threadPopoutsSupported;

export const isWorkspaceMenuItem = (action: string): action is `workspace:${string}` =>
  action.startsWith("workspace:");

type Kind = Extract<WorkspaceChange, { readonly threadKey: string }>["kind"];
const isKind = (value: string): value is Kind =>
  value === "addThread" ||
  value === "removeThread" ||
  value === "hideThread" ||
  value === "showThread";

/**
 * What a thread's menu offers about workspaces: in a workspace's window hiding it there, and for
 * a thread without a project adding it to a workspace or taking it out.
 */
export function workspaceMenuItems(
  threadRef: ScopedThreadRef,
  windowWorkspaceId: WorkspaceId | null,
  m: M,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const threadKey = scopedThreadKey(threadRef);
  const thread = readThreadShell(threadRef);
  if (thread === null) return [];
  const isWithoutProject = readProjects().some(
    (project) =>
      project.environmentId === thread.environmentId &&
      project.id === thread.projectId &&
      project.isScratch === true,
  );
  const item = (kind: Kind, id: WorkspaceId, label: string) => ({
    id: `workspace:${kind}:${id}` as const,
    label,
  });
  if (windowWorkspaceId !== null) {
    const workspace = readWorkspace(windowWorkspaceId);
    if (workspace === null) return [];
    return [
      workspace.hidden.has(threadKey)
        ? item("showThread", workspace.id, m(msg("Show in this workspace")))
        : item("hideThread", workspace.id, m(msg("Hide in this workspace"))),
      ...(workspace.threads.has(threadKey)
        ? [item("removeThread", workspace.id, m(msg("Remove from this workspace")))]
        : []),
    ];
  }
  if (!isWithoutProject) return [];
  return readWorkspaces().map((workspace) =>
    workspace.threads.has(threadKey)
      ? item("removeThread", workspace.id, m(msg`Remove from ${{ name: workspace.name }}`))
      : item("addThread", workspace.id, m(msg`Add to ${{ name: workspace.name }}`)),
  );
}

function checkRoom(count: number, m: M): boolean {
  if (workspacesHaveRoom(count)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Your workspaces are full")),
    description: m(
      msg`Together they remember ${{ count: MAX_WORKSPACE_THREADS }} added and hidden threads.`,
    ),
  });
  return false;
}

/** For several selected threads. */
export function hideThreadsInWorkspace(
  id: WorkspaceId,
  threadKeys: ReadonlyArray<string>,
  m: M,
): void {
  if (!checkRoom(threadKeys.length, m)) return;
  editWorkspace(id, ...threadKeys.map((threadKey) => ({ kind: "hideThread" as const, threadKey })));
}

/** Runs a `workspace:` item of the thread's menu. */
export function runWorkspaceMenuItem(
  threadRef: ScopedThreadRef,
  action: `workspace:${string}`,
  m: M,
): void {
  const [, kind = "", id = ""] = action.split(":");
  if (!isKind(kind)) return;
  if ((kind === "addThread" || kind === "hideThread") && !checkRoom(1, m)) return;
  editWorkspace(id, { kind, threadKey: scopedThreadKey(threadRef) });
}
