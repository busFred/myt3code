import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { readEnvironment } from "../state/environments";
import { editWorkspace, readWorkspace, workspacesHaveRoom } from "./data";
import { workspaceHasProject, workspaceProjectsOf } from "./members";
import type { WorkspaceId } from "./types";
import { useWorkspaceWindow } from "./windows";

const machineLabel = (machine: EnvironmentId) => readEnvironment(machine)?.label;

/** A project made or picked with "New project" in a workspace belongs to it. */
export function addProjectToWorkspace(
  id: WorkspaceId,
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "title" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
): void {
  const workspace = readWorkspace(id);
  if (workspace === null || workspaceHasProject(workspace, project)) return;
  editWorkspace(
    id,
    ...workspaceProjectsOf(project.title, [project], machineLabel).map((entry) => ({
      kind: "addProject" as const,
      project: entry,
    })),
  );
}

/** A thread without a project that is started in a workspace's window belongs to it. */
export function useJoinWorkspaceOnSend(draftId: DraftId | null, isWithoutProject: boolean): void {
  const workspaceId = useWorkspaceWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the draft store alone knows when a draft became a thread; every way of sending ends there
  useEffect(() => {
    if (workspaceId === null || draftId === null || !isWithoutProject) return;
    return useComposerDraftStore.subscribe((state, before) => {
      const startedAs = state.draftThreadsByThreadKey[draftId]?.promotedTo;
      if (startedAs == null || before.draftThreadsByThreadKey[draftId]?.promotedTo != null) return;
      if (!workspacesHaveRoom()) return;
      editWorkspace(workspaceId, { kind: "addThread", threadKey: scopedThreadKey(startedAs) });
    });
  }, [draftId, isWithoutProject, workspaceId]);
}
