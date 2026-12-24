import { createContext, use } from "react";

import { loadedVscodeLayout } from "../vscodeLayout";
import type { WorkspaceId } from "./types";

/** The workspace a window belongs to, also one dragged out of it. Null in the main window. */
export const WorkspaceWindowContext = createContext<WorkspaceId | null>(null);

export const useWorkspaceWindow = (): WorkspaceId | null => use(WorkspaceWindowContext);

/** Opens the workspace's window, or brings it forward. Only where `threadPopoutsSupported`. */
export function openWorkspaceWindow(id: WorkspaceId): void {
  loadedVscodeLayout()?.showWorkspaceWindow(id);
}

/**
 * Closes its windows. They keep their tabs and layout for the next time, on this computer.
 * Deleting a workspace needs no call: its windows follow the data.
 */
export function closeWorkspaceWindow(id: WorkspaceId): void {
  loadedVscodeLayout()?.closeWorkspace(id);
}
