import { useAtomValue } from "@effect/atom-react";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { FolderGit2Icon, FolderIcon } from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { readThreadFolderMove, useMoveThreadFolder } from "~/hooks/useMoveThreadFolder";
import { environmentThreadShells } from "~/state/threads";
import { type EnvMode, resolveLockedWorkspaceLabel } from "../BranchToolbar.logic";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

/** The folder a started thread works in, below its composer, and the ways to change it. */
export function ThreadFolderControl({
  threadRef,
  envMode,
  worktreePath,
  workspaceRoot,
  isScratch,
  isCheckout,
  projectIsRepository,
}: {
  threadRef: ScopedThreadRef;
  envMode: EnvMode;
  /** Null for the project folder, and while a worktree is still being prepared. */
  worktreePath: string | null;
  workspaceRoot: string;
  /** A No project thread, whose own folder is no worktree. */
  isScratch: boolean;
  /** The thread's folder is itself a Git checkout. */
  isCheckout: boolean;
  /** The project's folder is a Git repository or tracks some, so a worktree can come from it. */
  projectIsRepository: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const menuProps = useComposerMenuProps();
  const path = worktreePath ?? (envMode === "worktree" ? null : workspaceRoot);
  // A worktree's own name is long enough to cost every control in the strip its text.
  const name =
    path === workspaceRoot && !isCheckout
      ? gt`Project folder`
      : worktreePath !== null && isCheckout && !isScratch
        ? gt`Worktree`
        : resolveLockedWorkspaceLabel(worktreePath, envMode, m);
  const Icon = envMode === "worktree" && !isScratch ? FolderGit2Icon : FolderIcon;
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<ComposerControl size="xs" className="min-w-0 shrink" />}
            aria-label={gt`Folder: ${{ name }}`}
            data-composer-shortcut="composer.workspace"
            data-composer-context-control
          />
        }
        label={
          <div className="flex flex-col gap-0.5">
            <span>{name}</span>
            {path ? <span className="text-muted-foreground">{path}</span> : null}
          </div>
        }
      >
        <Icon aria-hidden className="size-3" />
        <ComposerContextLabel>{name}</ComposerContextLabel>
      </SharedTooltipTrigger>
      <MenuPopup {...menuProps} side="top" align="start">
        <ThreadFolderRows
          threadRef={threadRef}
          path={path}
          projectIsRepository={projectIsRepository}
        />
      </MenuPopup>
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
