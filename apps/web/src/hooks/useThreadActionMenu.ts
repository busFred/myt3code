import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import { type M, useMessages, msg } from "gt-react";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { threadSectionOf } from "@t3tools/contracts/threadTags";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "../components/ThreadGroupDialog";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import { openGuestShareDialog } from "../components/chat/guestShareDialogState";
import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
  buildSharedThreadMenuItems,
  sideChatMenuItems,
} from "../components/threadActionMenu.logic";
import { titleRegenerationToast } from "../components/threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { popOutThread, returnThread, threadPopoutsOffered } from "../threadPopoutActions";
import { isChatMovedOut } from "../threadPopoutStore";
import { buildThreadRouteParams, readRouterThread } from "../threadRoutes";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readProjects,
  readThreadShell,
  readEnvironmentSupportsSideChatPromotion,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readLocalApi } from "../localApi";
import { settleAndAdvance, snoozeAndAdvance } from "../settleAndAdvance";
import { configuredHostedAppUrl } from "../hostedPairing";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "./useThreadActions";
import { canShareWithGuestAtom } from "../components/chat/guestShareAvailability";
import { isListedInSection } from "../components/sidebar/listedInSection";
import { useVscodeLayout } from "../vscodeLayout";
import { shortcutLabelForCommand } from "../keybindings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";
import { contextMenuSourceOf } from "../contextMenuSource";
import {
  isWorkspaceMenuItem,
  runWorkspaceMenuItem,
  workspaceMenuItems,
  workspacesOffered,
} from "../workspaces/threadMenu";
import { useWorkspaceWindow } from "../workspaces/windows";

function failureToast(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

/** What the place that opens the menu adds to it. */
export interface ThreadMenuPlace {
  /** Omitted where no inline title editor is rendered; the rename item is then disabled. */
  readonly onStartRename?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  /** A pinned session's row in the list, where its place shows. */
  readonly pinMoves?: ThreadActionMenuState["pinMoves"];
  readonly onMovePin?: ((step: -1 | 1) => void) | undefined;
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
  /** The menu belongs to the thread's own tab, so opening to the side moves that tab. */
  readonly ofOpenTab?: boolean;
  /** The command palette draws icons and keeps its own order in both layouts. */
  readonly forPalette?: boolean;
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** Null where the caller has no project at hand; the thread's own is then looked up. */
  readonly projectCwd: string | null;
  /** Omitted where no inline title editor is rendered; the rename item is then disabled. */
  readonly onStartRename?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly canShareWithGuest: boolean;
  /** Only where the menu belongs to the open thread, which is what the shortcuts act on. */
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
}) {
  const m = useMessages();
  const { threadRef, projectCwd, onStartRename, onFind, canShareWithGuest, shortcutLabel } = input;
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
    leaveThreadSection,
  } = useThreadActions();
  const windowWorkspaceId = useWorkspaceWindow();
  const setThreadGroups = useSetThreadGroups();
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const promoteSideChat = useOrchestrationCommand(threadEnvironment.promoteSideChat, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const layout = useVscodeLayout(useClientSettings((s) => s.layoutMode === "vscode"));
  const popoutsOffered = useClientSettings(threadPopoutsOffered);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => failureToast(m(msg("Failed to copy path")), error, m),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => failureToast(m(msg("Failed to copy branch")), error, m),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => failureToast(m(msg("Failed to copy thread ID")), error, m),
  });

  const readMenuOf = (
    threadRef: ScopedThreadRef | null,
    {
      onStartRename,
      onFind,
      pinMoves,
      onMovePin,
      shortcutLabel,
      ofOpenTab,
      forPalette,
    }: ThreadMenuPlace = {},
  ) => {
    if (threadRef === null) return null;
    const thread = readThreadShell(threadRef);
    if (!thread) return null;
    const now = new Date();
    const configLoaded = readEnvironmentServerConfigLoaded(threadRef.environmentId);
    const supports = {
      settlement: configLoaded,
      autoSettleOptOut: readEnvironmentSupportsAutoSettleOptOut(threadRef.environmentId),
      snooze: configLoaded,
      pinning: configLoaded,
      titleRegeneration: configLoaded,
    };
    const isRegeneratingTitle = thread.titleRegeneration != null;
    const isSideChat = thread.lineage.sideChat === true;
    const snoozePresets = resolveSnoozePresets(now, timestampFormat, threadRef.environmentId, m);
    const groups = joinableGroups([thread]);
    // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
    const wasPoppedOut = isChatMovedOut(threadRef);
    const shared = layout !== null && forPalette !== true;
    const inSection = shared
      ? (isListedInSection(threadRef) ?? threadSectionOf(thread.source.tags)?.name !== undefined)
      : layout !== null && threadSectionOf(thread.source.tags)?.name !== undefined;
    const tabToSide =
      ofOpenTab === true ? layout?.readTabToSide({ kind: "server", threadRef }) : undefined;
    const openThread = shared ? readRouterThread(router) : null;
    const isOpenThread =
      openThread?.kind === "server" &&
      scopedThreadKey(openThread.threadRef) === scopedThreadKey(threadRef);
    const menuState: ThreadActionMenuState = {
      canOperate: readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
      canTriage: threadTriagePermitted(threadRef.environmentId),
      canFind: onFind !== undefined,
      // With Labs off, an open window still offers its way back.
      canPopout: popoutsOffered || wasPoppedOut,
      isPoppedOut: wasPoppedOut,
      canRename: onStartRename !== undefined,
      ...(groups ? { grouped: !!thread.group, groups } : {}),
      branch: thread.branch ?? null,
      isPinned: thread.pinnedAt != null,
      isSettled: supports.settlement && thread.settledOverride === "settled",
      autoSettleEnabled: thread.autoSettleDisabledAt == null,
      isSnoozed: supports.snooze && effectiveSnoozed(thread, { now: now.toISOString() }),
      canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
      isRegeneratingTitle,
      isRunning: !threadRuntimeCanArchive(thread.runtime),
      hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
      // A pin has no place to show while the thread's section lists it.
      supports: shared && inSection ? { ...supports, pinning: false } : supports,
      snoozePresets,
      canShareWithGuest: shared
        ? appAtomRegistry.get(canShareWithGuestAtom(threadRef.environmentId))
        : canShareWithGuest,
      canMoveWorkspace: canMoveThreadWorkspace(thread),
      canContinueElsewhere:
        threadCanStartHandoff(thread.handoff) && readCanMoveThreads(threadRef.environmentId),
      canTurnIntoProject: canTurnThreadIntoProject(threadRef),
      canLeaveSection: inSection,
      pinMoves,
      canTurnIntoSession:
        isSideChat && readEnvironmentSupportsSideChatPromotion(threadRef.environmentId),
      ...(shared
        ? isOpenThread
          ? {
              shortcutLabel: (command) =>
                shortcutLabelForCommand(appAtomRegistry.get(primaryServerKeybindingsAtom), command),
            }
          : {}
        : shortcutLabel
          ? { shortcutLabel }
          : {}),
    };
    const canOpenToSide =
      layout !== null &&
      (tabToSide ? !tabToSide.disabled : layout.canOpenThreadToSide({ kind: "server", threadRef }));
    const items = shared
      ? buildSharedThreadMenuItems(
          {
            ...menuState,
            isSideChat,
            canOpenToSide,
            confirmsDelete: confirmThreadDelete,
            workspaceItems:
              isSideChat || !workspacesOffered
                ? []
                : workspaceMenuItems([threadRef], windowWorkspaceId, m),
          },
          m,
        )
      : [
          ...(layout
            ? [
                {
                  id: "open-to-side" as const,
                  label: m(msg("Open to the side")),
                  disabled: !canOpenToSide,
                },
              ]
            : []),
          ...buildThreadActionMenuItems(menuState, m),
        ];
    const run = async (action: ThreadActionMenuId) => {
      if (isWorkspaceMenuItem(action)) {
        runWorkspaceMenuItem([threadRef], action, m);
        return;
      }
      if (action === "open-to-side") {
        if (tabToSide) tabToSide.run();
        else layout?.openThreadToSide({ kind: "server", threadRef });
        return;
      }
      const api = readLocalApi();
      if (!api) return;
      if (
        threadActionRequiresOperate(action) &&
        !(isThreadTriageAction(action)
          ? threadTriagePermitted(threadRef.environmentId)
          : readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      ) {
        failureToast(
          m(msg("Thread action unavailable")),
          new Error(m(msg("This connection cannot change threads."))),
          m,
        );
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                action.slice("snooze:".length),
                timestampFormat,
                threadRef.environmentId,
                m,
              );
        if (!preset || snoozeAndAdvance(threadRef, preset)) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      if (action.startsWith("group:")) {
        // Read again: a group can be renamed or removed while the menu is open.
        const group = joinableGroups([thread])?.find((g) => g.id === action.slice("group:".length));
        if (group) void setThreadGroups([{ thread, group }]);
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result), m);
        }
      };
      switch (action) {
        case "group":
          openThreadGroupDialog({ kind: "add", threads: [thread] });
          return;
        case "ungroup":
          void setThreadGroups(ungrouped([thread]));
          return;
        case "leave-section":
          await reportFailure(m(msg("Could not show the thread in the project list")), () =>
            leaveThreadSection(thread),
          );
          return;
        case "find":
          onFind?.(threadRef);
          return;
        case "popout":
          if (!wasPoppedOut) {
            popOutThread(threadRef, m);
            return;
          }
          returnThread(threadRef);
          // The thread comes into view in the main window. Chosen in the pop-out, its router
          // also brings that window to the front.
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
          return;
        case "project-settings": {
          const projects = readProjects();
          const project = projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          );
          if (!project) return;
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "new-thread-on-branch": {
          const result = await settlePromise(() =>
            handleNewThread(scopeProjectRef(threadRef.environmentId, thread.projectId), {
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              envMode: thread.worktreePath ? "worktree" : "local",
              startFromOrigin: false,
            }),
          );
          if (result._tag === "Failure") {
            failureToast(m(msg("Could not create thread")), squashAtomCommandFailure(result), m);
          }
          return;
        }
        case "settle":
          // A side chat stands beside its thread, so settling it moves on to no other thread.
          if (!isSideChat && settleAndAdvance(threadRef)) return;
          await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
          return;
        case "unsettle":
          await reportFailure(m(msg("Failed to un-settle thread")), () =>
            unsettleThread(threadRef),
          );
          return;
        case "unsnooze":
          await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
          return;
        case "pin":
          await reportFailure(m(msg("Failed to pin thread")), () => pinThread(threadRef));
          return;
        case "unpin": {
          await reportFailure(m(msg("Failed to unpin thread")), () =>
            confirmAndUnpinThread(threadRef),
          );
          return;
        }
        case "pin-up":
        case "pin-down":
          onMovePin?.(action === "pin-up" ? -1 : 1);
          return;
        case "auto-settle:enabled":
        case "auto-settle:disabled":
          await reportFailure(m(msg("Failed to update auto-settle")), () =>
            setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
          );
          return;
        case "rename":
          onStartRename?.();
          return;
        case "regenerate-title": {
          if (isRegeneratingTitle) return;
          const toast = titleRegenerationToast(
            [
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ],
            m,
          );
          if (toast) toastManager.add(toast);
          return;
        }
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "move-workspace":
          openThreadWorkspaceDialog(threadRef, "project");
          return;
        case "continue-elsewhere":
          openThreadHandoffDialog(threadRef);
          return;
        case "share-guest":
          openGuestShareDialog(threadRef);
          return;
        case "turn-into-project": {
          const result = await turnThreadIntoProject(threadRef);
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: m(msg("Project created")),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not turn thread into a project")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "turn-into-session": {
          const result = await promoteSideChat({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          });
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: m(msg("Side chat is now a session")),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not turn the side chat into a session")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "copy-path": {
          const workspacePath =
            thread.worktreePath ??
            projectCwd ??
            readProjects().find(
              (candidate) =>
                candidate.environmentId === thread.environmentId &&
                candidate.id === thread.projectId,
            )?.workspaceRoot;
          if (!workspacePath) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Path unavailable")),
                description: m(msg("This thread does not have a workspace path to copy.")),
              }),
            );
            return;
          }
          copyPathToClipboard(workspacePath, { path: workspacePath });
          return;
        }
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
          );
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(m(msg`Archive thread "${{ title: thread.title }}"?`)),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          let didArchive = false;
          const result = await archiveThread(threadRef, {
            onArchived: () => {
              didArchive = true;
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            failureToast(
              didArchive
                ? m(msg("Thread archived, but navigation failed"))
                : m(msg("Failed to archive thread")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Delete thread "${{ title: thread.title }}"?`),
                  m(msg("This permanently clears conversation history for this thread.")),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
            readThreadShell(threadRef) !== null
          ) {
            failureToast(m(msg("Failed to delete thread")), squashAtomCommandFailure(deleted), m);
          }
          return;
        }
        default:
          return;
      }
    };
    return { items, run };
  };

  /** The thread's menu as of now, and a runner for its actions. Null until the thread loads. */
  const readMenu = (place: ThreadMenuPlace = {}) =>
    readMenuOf(threadRef, { onStartRename, onFind, ...place });

  const showMenu = (
    readItems: () => ReturnType<typeof readMenu>,
    position: { x: number; y: number },
    source?: ContextMenuSource,
  ) => {
    void (async () => {
      const api = readLocalApi();
      if (!api) return;
      const menu = readItems();
      if (!menu) {
        failureToast(
          m(msg("Thread actions unavailable")),
          new Error(m(msg("This thread has not loaded yet."))),
          m,
        );
        return;
      }
      const clicked = await settlePromise(() =>
        api.contextMenu.show(menu.items, position, source, ...(layout ? [{ minWidth: 176 }] : [])),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      await menu.run(clicked.value);
    })();
  };

  const openMenu = (position: { x: number; y: number }, source?: ContextMenuSource) => {
    if (threadRef === null) return;
    showMenu(
      // Finding text belongs to the header's ⋯ menu in the layout that has one.
      () => readMenu(layout ? { onFind: undefined, ofOpenTab: true } : { shortcutLabel }),
      position,
      source,
    );
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu, readMenu, readMenuOf, showMenu };
}

/**
 * The right-click menu of a side chat in a list or a tab. The VS Code-like layout shows its one
 * thread menu; the native layout keeps settling, making it a session and deleting.
 */
export function useSideChatMenu() {
  const m = useMessages();
  const shared = useVscodeLayout(useClientSettings((s) => s.layoutMode === "vscode")) !== null;
  const { readMenuOf, showMenu } = useThreadActionMenu({
    threadRef: null,
    projectCwd: null,
    canShareWithGuest: false,
  });
  const readSideChatMenu = (threadRef: ScopedThreadRef, place?: ThreadMenuPlace) => {
    const menu = readMenuOf(threadRef, place);
    return menu && (shared ? menu : { ...menu, items: sideChatMenuItems(menu.items, m) });
  };
  return {
    readSideChatMenu,
    openSideChatMenu: (
      threadRef: ScopedThreadRef,
      event: ReactMouseEvent,
      place?: ThreadMenuPlace,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      showMenu(
        () => readSideChatMenu(threadRef, place),
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      );
    },
  };
}
