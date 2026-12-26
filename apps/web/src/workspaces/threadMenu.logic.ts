import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { type M, msg } from "gt-react";

import { addThreadChanges, workspaceThreads } from "./members";
import type { Workspace, WorkspaceChange, WorkspaceId } from "./types";

export type WorkspaceMenuId = `workspace:${string}`;
export const NEW_WORKSPACE = "workspace:new";

type Kind = Extract<WorkspaceChange, { readonly threadKey: string }>["kind"];
const isKind = (value: string): value is Kind =>
  value === "addThread" ||
  value === "removeThread" ||
  value === "hideThread" ||
  value === "showThread";

export interface WorkspaceMenuInput {
  /** The threads the menu is for, by scoped thread key. */
  readonly threadKeys: ReadonlyArray<string>;
  readonly workspaces: ReadonlyArray<Workspace>;
  readonly threads: Parameters<typeof workspaceThreads>[1];
  readonly projects: Parameters<typeof workspaceThreads>[2];
}

/** The ones a workspace has neither by themselves nor through their project or parent. */
function threadsNotIn(
  workspace: Workspace,
  { threadKeys, threads, projects }: WorkspaceMenuInput,
): ReadonlyArray<string> {
  const { shown } = workspaceThreads({ ...workspace, hidden: new Set() }, threads, projects);
  const inside = new Set(
    shown.map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  return threadKeys.filter((key) => !inside.has(key));
}

/**
 * What the menu of one or several threads offers about workspaces. In a workspace's window that is
 * hiding a thread there. Everywhere it is adding it to the workspaces that do not have it yet, and
 * taking it out of those it was added to by itself; one that is there through its project leaves
 * with that project.
 */
export function buildWorkspaceMenuItems(
  input: WorkspaceMenuInput,
  windowWorkspaceId: WorkspaceId | null,
  m: M,
): ReadonlyArray<ContextMenuItem<WorkspaceMenuId>> {
  const { threadKeys, workspaces } = input;
  const [only] = threadKeys;
  if (only === undefined) return [];
  const isOne = threadKeys.length === 1;
  const item = (kind: Kind, id: WorkspaceId, label: string) => ({
    id: `workspace:${kind}:${id}` as const,
    label,
  });
  const counted = (label: string, count = threadKeys.length) =>
    isOne ? label : `${label} (${count})`;
  const here = workspaces.find(({ id }) => id === windowWorkspaceId);
  const addable = workspaces.filter((workspace) => threadsNotIn(workspace, input).length > 0);
  return [
    ...(here === undefined
      ? []
      : [
          isOne && here.hidden.has(only)
            ? item("showThread", here.id, m(msg("Show in this workspace")))
            : item("hideThread", here.id, counted(m(msg("Hide in this workspace")))),
        ]),
    addable.length === 0
      ? { id: NEW_WORKSPACE, label: counted(m(msg("Add to new workspace…"))) }
      : {
          id: "workspace:add",
          label: counted(m(msg("Add to workspace"))),
          children: [
            ...addable.map((workspace) => item("addThread", workspace.id, workspace.name)),
            { id: NEW_WORKSPACE, label: m(msg("New workspace…")), separatorBefore: true },
          ],
        },
    ...workspaces.flatMap((workspace) => {
      const count = threadKeys.filter((key) => workspace.threads.has(key)).length;
      if (count === 0) return [];
      const label =
        workspace === here
          ? m(msg("Remove from this workspace"))
          : m(msg`Remove from ${{ name: workspace.name }}`);
      return [item("removeThread", workspace.id, counted(label, count))];
    }),
  ];
}

/** What an item of that menu changes, and how many threads the workspaces remember more. */
export function workspaceMenuChanges(input: WorkspaceMenuInput, action: WorkspaceMenuId) {
  const [, kind = "", id = ""] = action.split(":");
  const workspace = input.workspaces.find((entry) => entry.id === id);
  if (!isKind(kind) || workspace === undefined) return null;
  if (kind === "addThread") {
    const added = threadsNotIn(workspace, input);
    return { id, changes: addThreadChanges(workspace, added), remembered: added.length };
  }
  const targets =
    kind === "removeThread"
      ? input.threadKeys.filter((key) => workspace.threads.has(key))
      : input.threadKeys;
  return {
    id,
    changes: targets.map((threadKey): WorkspaceChange => ({ kind, threadKey })),
    remembered: kind === "hideThread" ? targets.length : 0,
  };
}
