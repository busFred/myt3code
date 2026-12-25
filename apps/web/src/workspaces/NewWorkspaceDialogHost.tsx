import { useAtomValue } from "@effect/atom-react";

import { DialogWindow } from "../components/DialogWindow";
import { closeNewWorkspaceDialog, newWorkspaceRequestAtom } from "./newWorkspaceDialog";
import { openWorkspaceWindow } from "./windows";
import { WorkspaceDialog } from "./WorkspaceDialog";

/** The dialog "New workspace…" in a thread's menu opens, from any window. */
export function NewWorkspaceDialogHost() {
  const request = useAtomValue(newWorkspaceRequestAtom);
  if (request === null) return null;
  const close = () => closeNewWorkspaceDialog(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <WorkspaceDialog
        workspace={null}
        initialThreads={request.threads}
        onClose={close}
        onCreated={openWorkspaceWindow}
      />
    </DialogWindow>
  );
}
