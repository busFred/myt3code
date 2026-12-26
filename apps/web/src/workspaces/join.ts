import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { readProjects } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { editWorkspace, readWorkspace, workspacesHaveRoom } from "./data";
import { workspaceHasProject, workspaceMembership, workspaceProjectsOf } from "./members";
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

/**
 * A thread started in a workspace's window belongs to it, also without a project or in a project
 * the workspace shows only for a single session.
 */
export function useJoinWorkspaceOnSend(
  draftId: DraftId | null,
  project: Pick<EnvironmentProject, "environmentId" | "id"> | null,
): void {
  const workspaceId = useWorkspaceWindow();
  const environmentId = project?.environmentId;
  const projectId = project?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the draft store alone knows when a draft became a thread; every way of sending ends there
  useEffect(() => {
    if (workspaceId === null || draftId === null || projectId === undefined) return;
    return useComposerDraftStore.subscribe((state, before) => {
      const startedAs = state.draftThreadsByThreadKey[draftId]?.promotedTo;
      if (startedAs == null || before.draftThreadsByThreadKey[draftId]?.promotedTo != null) return;
      const workspace = readWorkspace(workspaceId);
      if (workspace === null || environmentId === undefined || !workspacesHaveRoom()) return;
      const { has } = workspaceMembership(workspace, readProjects());
      if (has({ environmentId, id: projectId })) return;
      editWorkspace(workspaceId, { kind: "addThread", threadKey: scopedThreadKey(startedAs) });
    });
  }, [draftId, environmentId, projectId, workspaceId]);
}
