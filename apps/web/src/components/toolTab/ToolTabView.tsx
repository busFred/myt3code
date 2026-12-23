import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type EditorId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { projectScriptCwd, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { useGT } from "gt-react";
import { useEffect, useState, type ComponentProps } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { ComposerHandleContext } from "../../composerHandleContext";
import { isElectron } from "../../env";
import { FileMetadataThreadProvider } from "../../hooks/FileMetadataThreadProvider";
import { useOpenSurfaceInMainView } from "../../hooks/useOpenSurfaceInMainView";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useWorkspaceRevision } from "../../hooks/useWorkspaceRevision";
import { shortcutLabelForCommand } from "../../keybindings";
import { cycleThreadTerminal } from "../../lib/cycleThreadTerminal";
import { isEditableFocused } from "../../lib/editableFocus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { isPreviewFocused } from "../../lib/previewFocus";
import type { TerminalContextSelection } from "../../lib/terminalContext";
import {
  focusActivePanelTerminal,
  focusTerminal,
  getTerminalFocusOwner,
} from "../../lib/terminalFocus";
import {
  type FileTabMode,
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import {
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadVisibleTurnItems,
  useThreadCheckpointSummaries,
  useThreadHasSubagents,
  useThreadStatus,
} from "../../state/entities";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useEnvironment } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellStatus } from "../../state/shell";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../../state/vcs";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import { MAX_TERMINALS_PER_GROUP } from "../../types";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { RightPanelTerminalReconciler } from "../PersistentThreadTerminals";
import { usePreviewSession } from "../preview/usePreviewSession";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { toastManager } from "../ui/toast";
import { addTerminalContextToDraft, DetachedComposerDraftContext } from "./detachedComposer";
import { useMountedThreadChat, useOwnsThreadUpkeep } from "./threadToolHost";
import { useTerminalLaunchContext, useUnsavedFileSurfaces } from "./threadSurfaceState";

type SurfaceContentProps = ComponentProps<typeof RightPanelSurfaceContent>;

const NO_EDITORS: ReadonlyArray<EditorId> = [];
const NO_TERMINAL_LABELS: ReadonlyMap<string, string> = new Map();

export interface ToolTabViewProps {
  readonly threadRef: ScopedThreadRef;
  /** The surface in the thread's `rightPanelStore` state. */
  readonly surfaceId: string;
  /** Whether it is on screen; a hidden tool pauses its page, stream or shortcuts. */
  readonly visible: boolean;
  /** Whether it takes the tool shortcuts. True for at most one tool tab in a window. */
  readonly focused: boolean;
}

/**
 * One right panel surface, drawn from its thread alone. The thread's chat need not be mounted;
 * while it is, the tool uses that chat's composer and leaves the thread's upkeep to it.
 */
export function ToolTabView({ threadRef, surfaceId, visible, focused }: ToolTabViewProps) {
  const current = useRightPanelStore(
    (state) =>
      selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces.find(
        (surface) => surface.id === surfaceId,
      ) ?? null,
  );
  // A panel that animates closed still draws the surface its last tab showed.
  const [last, setLast] = useState(current);
  if (current !== null && current !== last) setLast(current);
  const surface = current ?? (last?.id === surfaceId ? last : null);
  if (surface === null) return null;
  return (
    <ToolSurface threadRef={threadRef} surface={surface} visible={visible} focused={focused} />
  );
}

/** What a thread's tools read of it, whether or not its chat is mounted. */
export function useToolThread(threadRef: ScopedThreadRef) {
  const { environmentId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const draft = useComposerDraftStore((store) => store.getDraftSessionByRef(threadRef));
  const draftId = useComposerDraftStore((store) => store.getDraftIdByRef(threadRef));
  const shellReady = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  // The shell leaves older settled threads out until something holds them open.
  useOpenThreadFamily(threadRef, shellReady && shell === null && draft === null);
  const projectId = shell?.projectId ?? draft?.projectId ?? null;
  const project = useProject(projectId === null ? null : scopeProjectRef(environmentId, projectId));
  const worktreePath = shell === null ? (draft?.worktreePath ?? null) : shell.worktreePath;
  const known = shell !== null || draft !== null;
  return {
    shell,
    project,
    projectId,
    worktreePath,
    workspaceRoot: worktreePath ?? project?.workspaceRoot,
    /** Null until the thread's first message creates it on the server. */
    serverThreadRef: shell === null && draft !== null ? null : threadRef,
    draftTarget: shell === null && draftId !== null ? draftId : threadRef,
    /** The environment has listed the thread and its projects, so an absent project is final. */
    settledProject: shellReady && known,
  };
}

type ToolThread = ReturnType<typeof useToolThread>;

function ToolSurface({
  threadRef,
  surface,
  visible,
  focused,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: RightPanelSurface;
  readonly visible: boolean;
  readonly focused: boolean;
}) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const view = useOwnerWindow();
  const thread = useToolThread(threadRef);
  const { shell, project } = thread;
  const chat = useMountedThreadChat(threadRef);
  const ownsUpkeep = useOwnsThreadUpkeep(threadRef, "thread");
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useEnvironment(environmentId)?.serverConfig ?? null;
  const settings = useEnvironmentSettings(environmentId);
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  const terminalOpen = useTerminalUiStateStore(
    (state) =>
      selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef).terminalOpen,
  );
  const { surfaceIds: pendingSurfaceIds, onPendingChange } = useUnsavedFileSurfaces(
    environmentId,
    thread.workspaceRoot,
  );
  const { closeSurface } = useRightPanelSurfaceClose({
    threadRef,
    // Only a device or conversation closes itself from its content; neither names a terminal.
    terminalLabelsById: NO_TERMINAL_LABELS,
  });
  const openInMainView = useOpenSurfaceInMainView(threadRef);
  const isLinkedThread = surface.kind === "linked-thread";
  const hasSubagents = useThreadHasSubagents(isLinkedThread ? thread.serverThreadRef : null);

  const sideThreadKind = sideThreadKindOf(shell);
  const takesMessages =
    canOperateThread &&
    (sideThreadKind === null || sideThreadComposer(sideThreadKind) === "composer");
  const composerDraftTarget = chat?.draftTarget ?? thread.draftTarget;
  const terminal = useToolTerminal(threadRef, surface, (selection) => {
    if (chat !== null) {
      chat.composerRef.current?.addTerminalContext(selection);
      return;
    }
    const added =
      takesMessages && addTerminalContextToDraft(threadRef, thread.draftTarget, selection);
    toastManager.add(
      added
        ? { type: "success", title: gt`Added to this chat's draft` }
        : { type: "error", title: gt`Unable to add to chat` },
    );
  });
  useTerminalTabShortcuts(
    // The chat hears only its own window's keys.
    focused && surface.kind === "terminal" && (chat === null || view !== window),
    view,
    threadRef,
    terminal,
  );
  const getShortcutContext = useStableCallback(
    () =>
      chat?.getShortcutContext() ?? {
        terminalFocus: getTerminalFocusOwner(view.document) !== null,
        terminalOpen,
        previewFocus: isPreviewFocused(view.document),
        previewOpen: visible && surface.kind === "preview",
        rightPanelOpen: true,
        editableFocus: isEditableFocused(view.document.activeElement),
        modelPickerOpen: false,
        composerFocus: false,
        vscodeLayout: true,
        isWeb: !isElectron,
        isDesktop: isElectron,
      },
  );
  const openFile = useStableCallback((relativePath: string, tabMode?: FileTabMode) => {
    if (project === null) return;
    useRightPanelStore.getState().openFile(threadRef, relativePath, undefined, tabMode);
  });

  const pullRequests = visibleThreadPullRequests(shell?.pullRequests ?? []);
  const content: Omit<SurfaceContentProps, "workspaceMutationId" | "workspaceRevision"> = {
    surface,
    activeSurfaceId: focused ? surface.id : null,
    threadRef,
    serverThreadRef: thread.serverThreadRef,
    environmentId,
    visible,
    composerDraftTarget,
    keybindings,
    previewScripts: project === null ? undefined : resolveProjectScripts(settings, project),
    getShortcutContext,
    onSendAnnotation: chat?.onSendAnnotation,
    onCloseSurface: closeSurface,
    onBackToSubagents:
      isLinkedThread && hasSubagents
        ? () => useRightPanelStore.getState().open(threadRef, "subagents")
        : undefined,
    onOpenInMainView: openInMainView,
    terminal: {
      ...terminal,
      keybindings,
      splitShortcutLabel: terminalShortcutLabel("terminal.split"),
      splitVerticalShortcutLabel: terminalShortcutLabel("terminal.splitVertical"),
      newShortcutLabel: terminalShortcutLabel("terminal.new"),
      closeShortcutLabel: terminalShortcutLabel("terminal.close"),
    },
    pullRequest: {
      capabilityKnown: serverConfig !== null,
      supported: serverConfig !== null,
      projectId: thread.projectId,
      pullRequests,
      linkedPullRequest: shell?.linkedPullRequest ?? null,
      branchPullRequest: shell?.branchPullRequest,
      onBack:
        shell !== null && serverConfig !== null && pullRequests.length > 1
          ? () => useRightPanelStore.getState().open(threadRef, "pull-requests")
          : undefined,
    },
    issuesSupported: serverConfig?.environment.capabilities.issues === true,
    files: {
      projectId: project?.id,
      projectName: project?.title ?? null,
      workspaceRoot: thread.workspaceRoot,
      availableEditors: serverConfig?.availableEditors ?? NO_EDITORS,
      pendingSurfaceIds,
      onOpenFile: openFile,
      onAttachFile: chat?.onAttachFile,
      attachFileBlockedReason:
        chat === null && takesMessages ? gt`Open this chat to add files to it` : undefined,
      onPendingChange,
    },
  };
  function terminalShortcutLabel(
    command: "terminal.split" | "terminal.splitVertical" | "terminal.new" | "terminal.close",
  ) {
    return (
      shortcutLabelForCommand(keybindings, command, {
        context: { terminalFocus: true, terminalOpen },
      }) ?? undefined
    );
  }

  const readsWorkspace =
    surface.kind === "diff" || surface.kind === "files" || surface.kind === "file";
  return (
    <ComposerHandleContext value={chat?.composerRef ?? null}>
      <DetachedComposerDraftContext
        value={chat === null && takesMessages ? thread.draftTarget : null}
      >
        {readsWorkspace ? (
          <WorkspaceSurfaceContent thread={thread} content={content} />
        ) : (
          <FileMetadataThreadProvider
            threadRef={threadRef}
            cwd={undefined}
            checkpoints={undefined}
            checkpointScopes={undefined}
          >
            <RightPanelSurfaceContent
              {...content}
              workspaceMutationId={null}
              workspaceRevision={null}
            />
          </FileMetadataThreadProvider>
        )}
        {ownsUpkeep ? (
          <>
            <RightPanelTerminalReconciler threadRef={threadRef} />
            {canOperatePreview && serverBrowser ? (
              <PreviewSessionSync threadRef={threadRef} />
            ) : null}
            {thread.settledProject && project === null ? (
              <WorkspacelessFilesReconciler threadRef={threadRef} />
            ) : null}
          </>
        ) : null}
      </DetachedComposerDraftContext>
    </ComposerHandleContext>
  );
}

/** A diff or file, read under the same revisions as the thread's chat, so both share each read. */
function WorkspaceSurfaceContent({
  thread,
  content,
}: {
  readonly thread: ToolThread;
  readonly content: Omit<SurfaceContentProps, "workspaceMutationId" | "workspaceRevision">;
}) {
  const { threadRef, environmentId } = content;
  const { shell, project, serverThreadRef: detailRef } = thread;
  const projection = useQuietThreadProjection(detailRef)?.projection;
  const visibleTurnItems = useQuietThreadVisibleTurnItems(detailRef);
  const status = useThreadStatus(detailRef);
  const checkpointSummaries = useThreadCheckpointSummaries(detailRef);
  const mutationId = deriveWorkspaceMutationId(
    visibleTurnItems,
    checkpointSummaries.at(-1)?.completedAt ?? null,
  );
  const { revision, pending } = useWorkspaceRevision({
    threadKey: scopedThreadKey(threadRef),
    unloaded:
      detailRef !== null &&
      status !== "live" &&
      status !== "deleted" &&
      !threadRuntimeIsActive(shell?.runtime),
    mutationId,
  });
  const gitCwd =
    thread.worktreePath ??
    (project === null
      ? null
      : projectScriptCwd({ project: { cwd: project.workspaceRoot }, worktreePath: null }));
  const gitStatusAtom =
    gitCwd === null ? null : vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } });
  // The key a mounted chat builds, so its read of the status and this one are the same read.
  const gitRevision =
    revision === null || gitCwd === null
      ? undefined
      : `${environmentId}\u0000${gitCwd}\u0000${revision}`;
  const gitStatus = useAtomValue(
    gitStatusAtom === null
      ? NO_CHAT_GIT_STATUS_ATOM
      : chatGitStatusAtom(
          pending
            ? revisionedQuery(gitStatusAtom, undefined, { startedUnder: gitRevision })
            : revisionedQuery(gitStatusAtom, mutationId === null ? undefined : gitRevision),
        ),
  );
  const head = gitStatus?.headSha ?? gitStatus?.refName ?? null;
  const ownsFileUpkeep = useOwnsThreadUpkeep(threadRef, "files");
  return (
    <FileMetadataThreadProvider
      threadRef={threadRef}
      cwd={thread.workspaceRoot}
      checkpoints={ownsFileUpkeep ? projection?.checkpoints : undefined}
      checkpointScopes={ownsFileUpkeep ? projection?.checkpointScopes : undefined}
    >
      <RightPanelSurfaceContent
        {...content}
        workspaceMutationId={head === null ? mutationId : `${mutationId ?? ""}:${head}`}
        workspaceRevision={revision}
      />
    </FileMetadataThreadProvider>
  );
}

/** The panel terminal's own actions, on this tab's surface rather than the thread's active one. */
function useToolTerminal(
  threadRef: ScopedThreadRef,
  surface: RightPanelSurface,
  addTerminalContext: (selection: TerminalContextSelection) => void,
) {
  const actions = useThreadTerminalActions(threadRef);
  const storeCloseTerminal = useTerminalUiStateStore((state) => state.closeTerminal);
  const [launchContext] = useTerminalLaunchContext(threadRef);
  const launch = (place: (terminalId: string) => void) => {
    const launched = actions.launchTerminal({ place });
    if (!launched) return;
    focusTerminal(threadRef, launched.terminalId);
    void launched.result;
  };
  const split = (direction: "horizontal" | "vertical") => {
    if (surface.kind !== "terminal" || surface.terminalIds.length >= MAX_TERMINALS_PER_GROUP)
      return;
    launch((terminalId) =>
      useRightPanelStore.getState().splitTerminal(threadRef, surface.id, terminalId, direction),
    );
  };
  return {
    launchContext,
    onAddTerminalContext: useStableCallback(addTerminalContext),
    onSplitTerminal: useStableCallback(() => split("horizontal")),
    onSplitTerminalVertical: useStableCallback(() => split("vertical")),
    onNewTerminal: useStableCallback(() =>
      launch((terminalId) => useRightPanelStore.getState().openTerminal(threadRef, terminalId)),
    ),
    onActiveTerminalChange: useStableCallback((terminalId: string) => {
      useRightPanelStore.getState().activateTerminal(threadRef, surface.id, terminalId);
      focusTerminal(threadRef, terminalId);
    }),
    onCloseTerminal: useStableCallback(
      (terminalId: string, target: ScopedThreadRef = threadRef) => {
        const closing = selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          target,
        ).surfaces.find(
          (entry) => entry.kind === "terminal" && entry.terminalIds.includes(terminalId),
        );
        if (!closing || !readEnvironmentScope(target.environmentId, AuthTerminalOperateScope))
          return;
        actions.closeTerminalSession(terminalId, target);
        storeCloseTerminal(target, terminalId);
        useRightPanelStore.getState().closeTerminal(target, closing.id, terminalId);
        // With its last terminal the tab closes, and its group moves the focus.
        if (closing.kind === "terminal" && closing.terminalIds.length > 1)
          focusActivePanelTerminal(target);
      },
    ),
  };
}

/** A mounted chat runs its thread's terminal keys; without one, the focused terminal tab does. */
function useTerminalTabShortcuts(
  enabled: boolean,
  view: Window,
  threadRef: ScopedThreadRef,
  {
    onSplitTerminal,
    onSplitTerminalVertical,
    onNewTerminal,
  }: Pick<
    ReturnType<typeof useToolTerminal>,
    "onSplitTerminal" | "onSplitTerminalVertical" | "onNewTerminal"
  >,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the terminal keys while no chat of the thread does
  useEffect(() => {
    if (!enabled) return;
    const handle = (run: () => unknown) => (event: KeyboardEvent) => {
      if (getTerminalFocusOwner(view.document) !== "right-panel") return false;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) run();
    };
    return registerCommands(
      {
        "terminal.split": handle(onSplitTerminal),
        "terminal.splitVertical": handle(onSplitTerminalVertical),
        "terminal.new": handle(onNewTerminal),
        "terminal.previous": handle(() =>
          cycleThreadTerminal(threadRef, "right-panel", "previous"),
        ),
        "terminal.next": handle(() => cycleThreadTerminal(threadRef, "right-panel", "next")),
      },
      { capture: true, view },
    );
  }, [enabled, view, threadRef, onSplitTerminal, onSplitTerminalVertical, onNewTerminal]);
}

function PreviewSessionSync({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(threadRef);
  return null;
}

function WorkspacelessFilesReconciler({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops file surfaces from the right panel store once the environment shows the thread has no workspace
  useEffect(() => {
    useRightPanelStore.getState().reconcileFileSurfaces(threadRef, false);
  }, [threadRef]);
  return null;
}
