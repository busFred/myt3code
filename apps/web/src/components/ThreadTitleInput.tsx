import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useState } from "react";

import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { ThreadRenameInput } from "./sidebar/SidebarThreadRow";
import { stackedThreadToast, toastManager } from "./ui/toast";

/** Renames a thread where its title stands. Mounted only while renaming. */
export function ThreadTitleInput({
  threadRef,
  title,
  onDone,
  className,
}: {
  threadRef: ScopedThreadRef;
  title: string;
  onDone: () => void;
  className?: string;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(title);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const commit = async () => {
    onDone();
    const next = draft.trim();
    if (next === title) return;
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    if (next.length === 0) {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    const result = await updateMetadata({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, title: next },
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Failed to rename thread`,
        description: error instanceof Error ? error.message : gt`An error occurred.`,
      }),
    );
  };
  return (
    <ThreadRenameInput
      title={draft}
      onTitleChange={setDraft}
      onCommit={() => void commit()}
      onCancel={onDone}
      className={className}
    />
  );
}
