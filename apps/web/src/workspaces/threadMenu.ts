import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { MAX_WORKSPACE_THREADS } from "@t3tools/shared/workspaces";
import { type M, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { readProjects, readThreadShell, readThreadShells } from "../state/entities";
import { threadPopoutsSupported } from "../threadPopoutStore";
import { editWorkspace, readWorkspaces, workspacesHaveRoom } from "./data";
import { openNewWorkspaceDialog } from "./newWorkspaceDialog";
import {
  buildWorkspaceMenuItems,
  NEW_WORKSPACE,
  workspaceMenuChanges,
  type WorkspaceMenuId,
} from "./threadMenu.logic";
import type { WorkspaceId } from "./types";

/** Separate windows need the desktop app, and a workspace is one. */
export const workspacesOffered = threadPopoutsSupported;

export const isWorkspaceMenuItem = (action: string): action is WorkspaceMenuId =>
  action.startsWith("workspace:");

const menuInput = (threadRefs: ReadonlyArray<ScopedThreadRef>) => ({
  threadKeys: threadRefs.filter((ref) => readThreadShell(ref) !== null).map(scopedThreadKey),
  workspaces: readWorkspaces(),
  threads: readThreadShells(),
  projects: readProjects(),
});

/** What the menu of one or several threads offers about workspaces. */
export const workspaceMenuItems = (
  threadRefs: ReadonlyArray<ScopedThreadRef>,
  windowWorkspaceId: WorkspaceId | null,
  m: M,
) => buildWorkspaceMenuItems(menuInput(threadRefs), windowWorkspaceId, m);

/** Says so when that many more threads do not fit. */
export function checkRoom(count: number, m: M): boolean {
  if (count === 0 || workspacesHaveRoom(count)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Your workspaces are full")),
    description: m(
      msg`Together they remember ${{ count: MAX_WORKSPACE_THREADS }} added and hidden threads.`,
    ),
  });
  return false;
}

/** Runs a `workspace:` item of the menu of these threads. */
export function runWorkspaceMenuItem(
  threadRefs: ReadonlyArray<ScopedThreadRef>,
  action: WorkspaceMenuId,
  m: M,
): void {
  const input = menuInput(threadRefs);
  if (action === NEW_WORKSPACE) {
    openNewWorkspaceDialog(input.threadKeys);
    return;
  }
  const change = workspaceMenuChanges(input, action);
  if (change === null || !checkRoom(change.remembered, m)) return;
  editWorkspace(change.id, ...change.changes);
}
