import { T, msg, useGT, useMessages, part, plural } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { DownloadIcon, FolderGit2Icon } from "lucide-react";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { projectCloneDisplayName } from "@t3tools/contracts/projectClone";
import { projectCloneProgressSummary } from "@t3tools/client-runtime/contract-labels";
import { useStableCallback } from "../../hooks/useStableCallback";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useRemoveClonedProject } from "../../hooks/useRemoveClonedProject";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useProjectClone, openProjectSubmodulePicker } from "../../state/projectClones";
import { dismissProjectFileCopy, useProjectFileCopy } from "../../lib/addProjectToMachine";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
/**
 * A project still being cloned or copied into place: the composer banner with its cancel,
 * retry, and remove actions, and the reason sending waits until it is done.
 */
export function useProjectCloneBanner(activeProjectRef: ScopedProjectRef | null) {
  const gt = useGT();
  const messages = useMessages();
  const activeProjectClone = useProjectClone(activeProjectRef);
  const cancelProjectClone = useAtomCommand(sourceControlEnvironment.cancelProjectClone, {
    reportFailure: false,
  });
  const retryProjectClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const fetchProjectCloneSubmodules = useAtomCommand(
    sourceControlEnvironment.fetchProjectCloneSubmodules,
    { reportFailure: false },
  );
  const removeClonedProject = useRemoveClonedProject();
  const runProjectCloneAction = async (
    title: string,
    action: () => Promise<AtomCommandResult<unknown, unknown>>,
  ): Promise<void> => {
    const result = await action();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
        }),
      );
    }
  };
  const runProjectCloneActionStable = useStableCallback(runProjectCloneAction);
  const activeProjectFileCopy = useProjectFileCopy(activeProjectRef);
  const projectCloneSendBlockReason =
    activeProjectClone?.phase === "running"
      ? gt`Cloning repository`
      : activeProjectClone?.submodules?.status === "fetching"
        ? gt`Fetching submodules`
        : activeProjectClone !== null && activeProjectClone.phase !== "done"
          ? gt`Repository not cloned`
          : activeProjectFileCopy?.phase === "copying"
            ? gt`Copying files`
            : null;
  const projectCloneBannerItem = (() => {
    if (activeProjectFileCopy?.phase === "failed" && activeProjectRef) {
      return {
        id: `project-file-copy:${activeProjectRef.projectId}`,
        variant: "error",
        icon: <DownloadIcon />,
        title: messages(activeProjectFileCopy.title),
        description: activeProjectFileCopy.failures.join("\n"),
        onDismiss: () => dismissProjectFileCopy(activeProjectRef),
      };
    }
    if (!activeProjectClone || !activeProjectRef) return null;
    const name = projectCloneDisplayName(activeProjectClone);
    const { environmentId, projectId } = activeProjectRef;
    const submodules = activeProjectClone.submodules;
    if (activeProjectClone.phase === "done") {
      if (!submodules) return null;
      if (submodules.status === "fetching") {
        return {
          id: `project-clone-submodules:${projectId}`,
          variant: "info",
          icon: <FolderGit2Icon />,
          title: gt`Fetching submodules for ${{ name }}`,
          actions: (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void runProjectCloneActionStable(
                  messages(msg("Failed to cancel fetching submodules")),
                  () => cancelProjectClone({ environmentId, input: { projectId } }),
                )
              }
            >
              <T>Cancel</T>
            </Button>
          ),
        };
      }
      const failed = submodules.status === "failed";
      const count = submodules.entries.length;
      return {
        id: `project-clone-submodules:${projectId}`,
        variant: failed ? "error" : "info",
        icon: <FolderGit2Icon />,
        title: failed
          ? gt`Failed to fetch submodules for ${{ name }}`
          : gt`${plural(
              { count },
              {
                one: part`${{ name }} has ${{ count }} submodule`,
                other: part`${{ name }} has ${{ count }} submodules`,
              },
            )}`,
        description: failed
          ? submodules.error
          : gt`They are not fetched yet. Choose which to fetch.`,
        actions: (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void runProjectCloneActionStable(messages(msg("Failed to skip submodules")), () =>
                  fetchProjectCloneSubmodules({ environmentId, input: { projectId, paths: [] } }),
                )
              }
            >
              <T context="button, fetches no submodules">Skip</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openProjectSubmodulePicker(activeProjectRef)}
            >
              <T context="button, opens the submodule picker">Choose…</T>
            </Button>
          </>
        ),
      };
    }
    if (activeProjectClone.phase === "running") {
      return {
        id: `project-clone:${projectId}`,
        variant: "info",
        icon: <DownloadIcon />,
        title: gt`Cloning ${{ name }}`,
        description: projectCloneProgressSummary(activeProjectClone, messages),
        actions: (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              void runProjectCloneActionStable(messages(msg("Failed to cancel clone")), () =>
                cancelProjectClone({ environmentId, input: { projectId } }),
              )
            }
          >
            <T>Cancel</T>
          </Button>
        ),
      };
    }
    const cancelled = activeProjectClone.phase === "cancelled";
    return {
      id: `project-clone:${projectId}`,
      variant: cancelled ? "warning" : "error",
      icon: <DownloadIcon />,
      title: cancelled ? gt`Cancelled cloning ${{ name }}` : gt`Failed to clone ${{ name }}`,
      description: cancelled ? gt`Retry to bring in the repository.` : activeProjectClone.error,
      actions: (
        <>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void removeClonedProject({ environmentId, projectId })}
          >
            <T>Remove project</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              void runProjectCloneActionStable(messages(msg("Failed to retry clone")), () =>
                retryProjectClone({ environmentId, input: { projectId } }),
              )
            }
          >
            <T context="verb, retries the clone">Retry</T>
          </Button>
        </>
      ),
    };
  })() as ComposerBannerStackItem | null;
  return {
    projectCloneBannerItem,
    projectCloneSendBlockReason,
  };
}
