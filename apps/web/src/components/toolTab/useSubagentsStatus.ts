import {
  filterNonRolledBackSubagentShells,
  partitionProjectionSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  useDescendantSubagentShells,
  useQuietThreadProjection,
  useQuietThreadShell,
  useReopenedRemoteTasks,
} from "../../state/entities";
import { hasActiveFamilySubagents } from "../chat/threadSubagentsPanel.logic";

/** What a thread's subagents want or do, as its chat's own panel tab says it. */
export function useSubagentsStatus(
  threadRef: ScopedThreadRef | null,
): "approval" | "user_input" | "running" | null {
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const children = useDescendantSubagentShells(threadRef);
  const reopenedRemoteTaskIds = useReopenedRemoteTasks(threadRef);
  const { eligible, rolledBackOnlyChildThreadIds } = partitionProjectionSubagents(projection);
  const childSubagentShells = filterNonRolledBackSubagentShells(
    children,
    rolledBackOnlyChildThreadIds,
  );
  const requests = childSubagentShells.map(subagentRequest);
  if (requests.includes("approval")) return "approval";
  if (requests.includes("user_input")) return "user_input";
  return hasActiveFamilySubagents({
    projectedSubagents: eligible,
    pendingSubagentTasks: (shell?.pendingBackgroundTasks ?? []).filter(
      (task) => task.kind === "subagent",
    ),
    runningSubagentCount: shell?.runningSubagentCount ?? 0,
    childSubagentShells,
    reopenedRemoteTaskIds,
  })
    ? "running"
    : null;
}
