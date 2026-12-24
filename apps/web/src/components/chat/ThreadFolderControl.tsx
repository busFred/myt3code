import { useAtomValue } from "@effect/atom-react";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { FolderGit2Icon, FolderIcon } from "lucide-react";
import { use } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { readThreadFolderMove, useMoveThreadFolder } from "~/hooks/useMoveThreadFolder";
import { environmentThreadShells } from "~/state/threads";
import { type EnvMode, resolveLockedWorkspaceLabel } from "../BranchToolbar.logic";
import { ToolbarMenuContext } from "../ToolbarOverflow";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The folder a thread works in, as an icon beside its branch, and the ways to change it. */
export function ThreadFolderControl({
  threadRef,
  envMode,
  worktreePath,
  workspaceRoot,
  isScratch,
  projectIsRepository,
}: {
  threadRef: ScopedThreadRef;
  envMode: EnvMode;
  /** Null for the project folder, and while a worktree is still being prepared. */
  worktreePath: string | null;
  workspaceRoot: string;
  /** A No project thread, whose own folder is no worktree. */
  isScratch: boolean;
  /** The project's folder is a Git repository or tracks some, so a worktree can come from it. */
  projectIsRepository: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const inMenu = use(ToolbarMenuContext) !== null;
  const path = worktreePath ?? (envMode === "worktree" ? null : workspaceRoot);
  const name = resolveLockedWorkspaceLabel(worktreePath, envMode, m);
  const Icon = envMode === "worktree" && !isScratch ? FolderGit2Icon : FolderIcon;
  const rows = (
    <ThreadFolderRows threadRef={threadRef} path={path} projectIsRepository={projectIsRepository} />
  );
  if (inMenu) {
    return (
      <MenuSub>
        <MenuSubTrigger>
          <Icon />
          <MenuItemLabel>{name}</MenuItemLabel>
        </MenuSubTrigger>
        <MenuSubPopup>{rows}</MenuSubPopup>
      </MenuSub>
    );
  }
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<Button variant="ghost" size="icon-xs" aria-label={gt`Folder: ${{ name }}`} />}
          />
        }
        side="bottom"
        label={
          <div className="flex flex-col gap-0.5">
            <span>{name}</span>
            {path ? <span className="text-muted-foreground">{path}</span> : null}
          </div>
        }
      >
        <Icon aria-hidden />
      </SharedTooltipTrigger>
      <MenuPopup align="end">{rows}</MenuPopup>
    </Menu>
  );
}

function ThreadFolderRows({
  threadRef,
  path,
  projectIsRepository,
}: {
  threadRef: ScopedThreadRef;
  path: string | null;
  projectIsRepository: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  // Subscribes, so the entry follows the agent starting and stopping while the menu is open.
  useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const move = readThreadFolderMove(threadRef, projectIsRepository, m);
  const moveThreadFolder = useMoveThreadFolder();
  const { copyToClipboard } = useCopyToClipboard();
  return (
    <>
      {move ? (
        <MenuItem
          disabled={move.disabledReason !== null}
          onClick={() => void moveThreadFolder(threadRef, move.to)}
        >
          <span className="flex min-w-0 flex-col">
            <MenuItemLabel>{move.label}</MenuItemLabel>
            {move.disabledReason ? (
              <span className="text-xs text-muted-foreground">{move.disabledReason}</span>
            ) : null}
          </span>
        </MenuItem>
      ) : null}
      <MenuItem
        disabled={path === null}
        onClick={() => path && copyToClipboard(formatFilePathForClipboard(path), undefined)}
      >
        <MenuItemLabel>{gt`Copy path`}</MenuItemLabel>
      </MenuItem>
    </>
  );
}
