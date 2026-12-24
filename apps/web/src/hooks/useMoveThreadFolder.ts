import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { type M, msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { readLocalApi } from "../localApi";
import { readProjects, readThreadShell } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { canMoveThreadWorkspace, readCanMoveThreadToNewWorktree } from "../state/threadWorkspace";
import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";

export interface ThreadFolderMove {
  readonly to: "worktree" | "project";
  readonly label: string;
  /** Why the move cannot start now. */
  readonly disabledReason: string | null;
}

/**
 * The move between the project folder and a worktree that the thread's menu offers, or null when
 * its server is too old for it, the user may not, or the thread has no project folder to leave.
 */
export function readThreadFolderMove(
  threadRef: ScopedThreadRef,
  projectIsRepository: boolean,
  m: M,
): ThreadFolderMove | null {
  const thread = readThreadShell(threadRef);
  if (!thread || !canMoveThreadWorkspace(thread)) return null;
  const project = readProjects().find(
    (candidate) =>
      candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
  );
  if (!project || project.isScratch) return null;
  const to = thread.worktreePath === null ? "worktree" : "project";
  if (to === "worktree" && !readCanMoveThreadToNewWorktree(threadRef.environmentId)) return null;
  return {
    to,
    label:
      to === "worktree"
        ? m(msg("Move to a new worktree…"))
        : m(msg("Move back to the project folder")),
    disabledReason: !threadRuntimeCanArchive(thread.runtime)
      ? m(msg("Finish or stop the current work first."))
      : to === "worktree" && !projectIsRepository
        ? m(msg("This project is not a Git repository."))
        : null,
  };
}

/** Moves a thread between its project's folder and a worktree, after saying what stays behind. */
export function useMoveThreadFolder() {
  const m = useMessages();
  const toWorktree = useAtomCommand(projectEnvironment.moveThreadToNewWorktree, {
    reportFailure: false,
  });
  const toProject = useAtomCommand(projectEnvironment.moveThreadWorkspace, {
    reportFailure: false,
  });
  const readStatus = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, {
    reportFailure: false,
  });

  return async (threadRef: ScopedThreadRef, to: ThreadFolderMove["to"]) => {
    const thread = readThreadShell(threadRef);
    const api = readLocalApi();
    if (!thread || !api) return;
    const { environmentId, threadId } = threadRef;
    const projectFolder = readProjects().find(
      (project) => project.environmentId === environmentId && project.id === thread.projectId,
    )?.workspaceRoot;
    const folder = thread.worktreePath ?? projectFolder;
    if (folder === undefined || projectFolder === undefined) return;

    const read = await readStatus({ environmentId, input: { cwd: folder, omitResult: false } });
    const status = read._tag === "Success" && "isRepo" in read.value ? read.value : null;
    // An unread status counts as uncommitted edits, so nobody is told that nothing stays behind.
    const clean = status?.isRepo === true && !status.hasWorkingTreeChanges;
    const staysBehind =
      status === null || !status.isRepo
        ? m(msg`Any uncommitted edits stay behind in ${{ folder }}.`)
        : m(msg`Your uncommitted edits stay behind in ${{ folder }}.`);
    const question =
      to === "worktree"
        ? [
            m(msg`Move "${{ title: thread.title }}" to a new worktree?`),
            clean
              ? m(msg("It starts from the last commit. There are no uncommitted edits."))
              : `${m(msg("It starts from the last commit."))} ${staysBehind}`,
          ]
        : clean
          ? null
          : [m(msg`Move "${{ title: thread.title }}" back to the project folder?`), staysBehind];
    if (question !== null && !(await api.dialogs.confirm(question.join("\n")))) return;

    const report = (type: "success" | "warning" | "error", title: string, description?: string) =>
      toastManager.add(
        stackedThreadToast({ type, title, ...(description ? { description } : {}) }),
      );
    const failed = (result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>) => {
      if (isAtomCommandInterrupted(result)) return;
      report(
        "error",
        m(msg("Could not move the thread")),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
      );
    };
    if (to === "project") {
      const result = await toProject({
        environmentId,
        input: { threadId, target: { type: "project", projectId: thread.projectId } },
      });
      if (result._tag === "Failure") return failed(result);
      report(
        "success",
        m(msg("Moved back to the project folder")),
        m(msg("The next message runs there. The worktree stays.")),
      );
      return;
    }
    const result = await toWorktree({ environmentId, input: { threadId } });
    if (result._tag === "Failure") return failed(result);
    const { branch, setupScript, leftOutDetail } = result.value;
    const problems = [
      setupScript.status === "failed"
        ? m(msg`The setup script failed: ${{ detail: setupScript.detail }}`)
        : null,
      leftOutDetail ?? null,
    ].filter((problem) => problem !== null);
    report(
      problems.length > 0 ? "warning" : "success",
      m(msg`Moved to a new worktree on ${{ branch }}`),
      [m(msg("The next message runs there.")), ...problems].join(" "),
    );
  };
}
