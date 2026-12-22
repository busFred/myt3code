import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { useRouter } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { MessageSquareIcon, MessagesSquareIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { useBrowserDefaults } from "../../browser/browserDefaults";
import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { isPreviewSupportedInRuntime } from "../../previewStateStore";
import { openDraftInPane, openInPane, openSideChatInPane } from "../../chatPaneActions";
import { chatTabKey, findChatPane, type ToolTab } from "../../chatPaneLayout.logic";
import { useChatPaneStore } from "../../chatPaneStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useDiffPanelStore } from "../../diffPanelStore";
import { focusTerminal } from "../../lib/terminalFocus";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  withPullRequestUrlHost,
} from "../../rightPanelStore";
import { readLoadedDeviceState } from "../../state/device";
import {
  useEnvironmentSupportsServerBrowser,
  useQuietThreadProjection,
  useThreadCheckpointSummaries,
  useThreadHasSubagents,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../../state/vcs";
import { textDirection } from "../../textDirection";
import { useThreadPopout } from "../../threadPopoutStore";
import { openDeviceSetupDialog } from "../chat/ChatOverlayHosts";
import { needsDeviceSetup } from "../chat/useRightPanelActions";
import { useSideChat } from "../chat/useSideChat";
import { recallCheckoutIsRepo } from "../ChatView.logic";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { threadPullRequestPanelTarget } from "../pullRequest/pullRequestDetail.logic";
import {
  RightPanelEmptyState,
  shouldOpenDefaultBrowserProfileFromMenuClick,
  type SurfaceAction,
  surfaceLauncherActions,
  type SurfaceLauncherProps,
  SurfaceMenuItem,
  surfaceShortcutActionForKey,
} from "../RightPanelTabs";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import {
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { useMountedThreadChat } from "./threadToolHost";
import { ToolTabIcon, useToolTabTitle } from "./toolTabLabel";
import { useToolThread } from "./ToolTabView";

// Without a chat to open tools for, every tool is off and only "New chat" works.
const NO_THREAD = scopeThreadRef(EnvironmentId.make("none"), ThreadId.make("none"));

/** Tools in the order the menu lists them, after the chats. */
const MENU_ORDER = "NSFTBDPLMA";

/** What a group can open, for `owner`'s thread. Nothing here needs that thread's chat mounted. */
function useToolLauncher(paneId: number, owner: ScopedThreadRef | null) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const threadRef = owner ?? NO_THREAD;
  const { environmentId } = threadRef;
  const { shell, project, projectId, workspaceRoot, serverThreadRef, draftTarget } =
    useToolThread(threadRef);
  const serverRef = owner === null ? null : serverThreadRef;
  const chat = useMountedThreadChat(threadRef);
  const serverConfig = useEnvironment(environmentId)?.serverConfig ?? null;
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const terminalActions = useThreadTerminalActions(owner);
  const isRepo = useAtomValue(
    workspaceRoot === undefined
      ? NO_CHAT_GIT_STATUS_ATOM
      : chatGitStatusAtom(vcsEnvironment.status({ environmentId, input: { cwd: workspaceRoot } })),
    (status) => status?.isRepo,
  );
  const turnDiffs = useThreadCheckpointSummaries(serverRef);
  const hasSubagents = useThreadHasSubagents(serverRef);
  const runs = useQuietThreadProjection(serverRef)?.projection.runs;
  const poppedOut = useThreadPopout(owner) !== undefined;
  const pullRequests = visibleThreadPullRequests(shell?.pullRequests ?? []);
  const pullRequest =
    projectId === null
      ? null
      : threadPullRequestPanelTarget({
          projectId,
          pullRequests,
          linkedPullRequest: shell?.linkedPullRequest,
          branchPullRequest: shell?.branchPullRequest,
        });

  const isSubagent =
    shell?.lineage.relationshipToParent === "subagent" || (shell?.delegatedFrom ?? null) !== null;
  const sideChatSupported = serverConfig?.environment.capabilities.sideChats === true;
  const sideChatDisabledReason =
    owner === null
      ? gt`Open a chat first.`
      : shell?.lineage.sideChat === true
        ? gt`Side chats cannot start side chats.`
        : isSubagent
          ? gt`Subagent threads cannot start side chats.`
          : serverConfig === null
            ? gt`Side chats are not ready yet. Try again in a moment.`
            : !sideChatSupported
              ? gt`Update this environment's T3 Code server to use side chats.`
              : poppedOut
                ? gt`Return to the main window to start a side chat.`
                : serverRef === null
                  ? gt`Side chats start after the first message.`
                  : orchestrationV2WorktreePending(shell?.worktreePath ?? null, runs ?? [])
                    ? gt`Available once the thread's worktree is set up.`
                    : null;
  const sideChat = useSideChat({
    threadRef:
      serverRef !== null && canOperateThread && sideChatDisabledReason === null ? serverRef : null,
    readSettings: () => {
      const draft = useComposerDraftStore.getState().getComposerDraft(draftTarget);
      const provider = draft?.activeProvider;
      return {
        runtimeMode: draft?.runtimeMode ?? shell!.runtimeMode,
        modelSelection:
          chat?.composerRef.current?.getSendContext().selectedModelSelection ??
          (provider ? draft?.modelSelectionByProvider[provider] : undefined) ??
          shell?.modelSelection,
      };
    },
    onError: (title) => {
      toastManager.add({ type: "error", title });
    },
  });

  const panels = () => useRightPanelStore.getState();
  const here = (run: () => void | PromiseLike<unknown>) => () => openInPane(paneId, run);
  const addBrowser = async (profileId?: string) => {
    const result = await addBrowserSurface({
      threadRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isBrowserSettingsReadError(error)) {
      toastManager.add({
        type: "error",
        title: gt`Unable to open browser`,
        description: errorDisplayMessage(error, m) ?? error.message,
      });
    }
  };
  const launcher: SurfaceLauncherProps = {
    open: true,
    browserProfiles: useBrowserDefaults().profiles,
    onAddBrowser: here(() => addBrowser()),
    onAddBrowserInProfile: (profileId) => openInPane(paneId, () => addBrowser(profileId)),
    onAddTerminal: here(() => {
      const launched = terminalActions.launchTerminal({
        place: (terminalId) => panels().openTerminal(threadRef, terminalId),
      });
      if (!launched) return;
      focusTerminal(threadRef, launched.terminalId);
      void launched.result;
    }),
    onAddDiff: here(() => {
      useDiffPanelStore.getState().selectDefaultScope(threadRef);
      panels().open(threadRef, "diff");
    }),
    onAddFiles: here(() => panels().open(threadRef, "files")),
    onAddPullRequest: here(() => {
      if (pullRequest) panels().openPullRequest(threadRef, withPullRequestUrlHost(pullRequest));
    }),
    onAddPullRequests: here(() => panels().open(threadRef, "pull-requests")),
    onAddDevice: here(() => {
      // The setup dialog belongs to the chat; without one the device tab walks through it.
      if (
        chat !== null &&
        needsDeviceSetup(readLoadedDeviceState(environmentId), serverConfig?.settings ?? null)
      )
        openDeviceSetupDialog(scopedThreadKey(threadRef));
      else panels().open(threadRef, "device");
    }),
    onAddSubagents: here(() => panels().open(threadRef, "subagents")),
    onAddSideChat: () => {
      if (serverRef) void openSideChatInPane(serverRef, paneId, () => sideChat.open());
    },
    browserAvailable:
      owner !== null && canOperatePreview && (isPreviewSupportedInRuntime() || serverBrowser),
    terminalAvailable: project !== null && canOperateTerminal,
    filesAvailable: project !== null,
    diffAvailable:
      project !== null &&
      ((isRepo ?? recallCheckoutIsRepo(environmentId, workspaceRoot ?? null) ?? true) ||
        (project.trackedFolders?.length ?? 0) > 0 ||
        turnDiffs.some((summary) => summary.repositories !== undefined)),
    pullRequestAvailable: serverConfig !== null && pullRequest !== null,
    pullRequestsAvailable:
      serverRef !== null &&
      ((serverConfig !== null && pullRequests.length > 0) || (shell?.issues?.length ?? 0) > 0),
    deviceAvailable: owner !== null,
    subagentsAvailable: hasSubagents,
    sideChatAvailable: sideChat.available,
    sideChatDisabledReason,
  };
  const newChat = {
    label: msg("New chat"),
    icon: MessagesSquareIcon,
    shortcut: "N",
    available: true,
    disabledReason: "",
    onClick: () => openDraftInPane(router, paneId, owner),
  };
  const actions = [newChat, ...surfaceLauncherActions(launcher, m)]
    .map((action) => (action.shortcut === "S" ? { ...action, icon: MessageSquareIcon } : action))
    .toSorted(
      (left, right) => MENU_ORDER.indexOf(left.shortcut) - MENU_ORDER.indexOf(right.shortcut),
    ) as ReadonlyArray<SurfaceAction>;
  return { launcher, actions };
}

/** An empty group's body: the same list its `+` menu has. */
export function ToolLauncherBody({
  paneId,
  owner,
  open,
}: {
  paneId: number;
  owner: ScopedThreadRef | null;
  /** Whether the group has the focus, so it takes the letters. */
  open: boolean;
}) {
  const { launcher, actions } = useToolLauncher(paneId, owner);
  return <RightPanelEmptyState {...launcher} open={open} actions={actions} />;
}

const NO_SURFACES: ReadonlyArray<RightPanelSurface> = [];

/** A group's `+` menu, mounted while it is open: it reads much of the thread. */
export function ToolLauncherMenu({
  paneId,
  owner,
  onClose,
}: {
  paneId: number;
  owner: ScopedThreadRef | null;
  onClose: () => void;
}) {
  const m = useMessages();
  const { launcher, actions } = useToolLauncher(paneId, owner);
  const surfaces = useRightPanelStore((state) =>
    owner ? selectThreadRightPanelState(state.byThreadKey, owner).surfaces : NO_SURFACES,
  );
  const layout = useChatPaneStore((state) => state.layout);
  const putAway =
    owner === null
      ? []
      : surfaces
          .filter((surface) => surface.kind !== "thread")
          .map((surface): ToolTab => ({ kind: "tool", threadRef: owner, surfaceId: surface.id }))
          .filter((tab) => findChatPane(layout, tab) === undefined);
  const onKeyDownCapture = (event: KeyboardEvent) => {
    const action = surfaceShortcutActionForKey(actions, event.nativeEvent);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
    action.onClick();
  };
  return (
    <MenuPopup align="end" onKeyDownCapture={onKeyDownCapture}>
      {actions.map((action) => {
        const Icon = action.icon;
        const separator = action.shortcut === "F" ? <MenuSeparator /> : null;
        if (action.shortcut === "B" && action.available) {
          return (
            <MenuSub key={action.shortcut}>
              <MenuSubTrigger
                className="[&>svg:last-child]:ms-0"
                aria-keyshortcuts={action.shortcut}
                onClick={(event) => {
                  const pointerType =
                    "pointerType" in event.nativeEvent &&
                    typeof event.nativeEvent.pointerType === "string"
                      ? event.nativeEvent.pointerType
                      : undefined;
                  if (!shouldOpenDefaultBrowserProfileFromMenuClick(pointerType)) return;
                  onClose();
                  action.onClick();
                }}
              >
                <Icon />
                {m(action.label)}
                <MenuShortcut>{action.shortcut}</MenuShortcut>
              </MenuSubTrigger>
              <MenuSubPopup className="max-w-56">
                {launcher.browserProfiles.map((profile) => (
                  <MenuItem
                    key={profile.id}
                    onClick={() => launcher.onAddBrowserInProfile(profile.id)}
                  >
                    <span className="min-w-0 truncate" dir={textDirection(profile.name)}>
                      {profile.name}
                    </span>
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          );
        }
        return (
          <div key={action.shortcut}>
            {separator}
            <SurfaceMenuItem
              available={action.available}
              disabledReason={action.disabledReason}
              shortcut={action.shortcut}
              {...("onPreload" in action ? { onPreload: action.onPreload } : {})}
              onClick={action.onClick}
            >
              <Icon />
              {m(action.label)}
            </SurfaceMenuItem>
          </div>
        );
      })}
      {putAway.length > 0 ? <MenuSeparator /> : null}
      {putAway.map((tab) => (
        <PutAwayTool key={chatTabKey(tab)} tab={tab} paneId={paneId} />
      ))}
    </MenuPopup>
  );
}

/** A tool the thread still has that no group shows. */
function PutAwayTool({ tab, paneId }: { tab: ToolTab; paneId: number }) {
  const title = useToolTabTitle(tab);
  return (
    <MenuItem
      onClick={() =>
        openInPane(paneId, () =>
          useRightPanelStore.getState().activateSurface(tab.threadRef, tab.surfaceId),
        )
      }
    >
      <ToolTabIcon tab={tab} />
      <span className="min-w-0 truncate">{title}</span>
    </MenuItem>
  );
}
