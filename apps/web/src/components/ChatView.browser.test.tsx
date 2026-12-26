import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import {
  openThreadPopout,
  threadPopoutWindow,
  closeAllThreadPopouts,
  useThreadPopoutStore,
} from "~/threadPopoutStore";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { createMemoryHistory } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TerminalMetadataStreamEvent } from "@t3tools/contracts/terminal";
import type { VcsStatusStreamEvent } from "@t3tools/contracts/git";
import { AppRoot } from "~/AppRoot";
import "~/components/DiffPanel";
import "~/components/files/FilePreviewPanel";
import "~/components/ThreadTerminalDrawer";
import appCss from "~/index.css?inline";
import { ToolTabView } from "~/components/toolTab/ToolTabView";
import { useThreadWorkspaceRevision, useWorkspaceVisit } from "~/hooks/useWorkspaceRevision";
import { loadVscodeLayout } from "~/vscodeLayout";
import { EMPTY_CHAT_PANE_LAYOUT, openChatTab, openPaneWindow } from "~/chatPaneLayout.logic";
import { startPaneWindows } from "~/paneWindows";
import { useChatPaneStore } from "~/chatPaneStore";
import { useClosedViewStore } from "~/closedViewStore";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { getRouter } from "~/router";
import { moveTabToNewWindow } from "~/chatPaneActions";
import { openBranchRestoreConfirm } from "~/components/chat/ChatOverlayHosts";
import { dismissChatOverlays } from "~/components/chat/threadOverlayRetention";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { createWorkspace, deleteWorkspace, editWorkspace } from "~/workspaces/data";
import { openWorkspaceWindow } from "~/workspaces/windows";
import { everywhereLoadedAtom } from "~/settingsWindow/everywhere/everywhereStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act, stubGlobal, render } from "../../test/render";

// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
  });
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: "docs" }));
    await userEvent.click(page.getByRole("option", { name: /docs$/ }).nth(1));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    await using _app = await openApp(`/draft/${draftId}`);
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await userEvent.hover(page.getByRole("button", { name: /^Thread actions for/ }));
  await expect
    .element(page.getByText(/^Started by an agent on/), { timeout: 5_000 })
    .toHaveTextContent("Started by an agent on Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${beta.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

// Highlighting and the terminal engine load on first use, which a loaded machine takes seconds for.
const FIRST_DRAW = { timeout: 10_000 };
const TOOL_TERMINAL_ID = "tool-terminal";
const TERMINAL_TAB = /^(Tool shell|tool-terminal)$/;
const TOOL_AT = "2026-03-17T19:12:28.000Z";
const TOOL_GIT_STATUS: VcsStatusStreamEvent = {
  _tag: "snapshot",
  local: {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: "feature",
    headSha: "abc123",
    hasWorkingTreeChanges: true,
    workingTree: { files: [], insertions: 1, deletions: 0 },
  },
  remote: { hasUpstream: false, aheadCount: 0, behindCount: 0, pr: null },
};
const TOOL_DIFF = [
  "diff --git a/changed.ts b/changed.ts",
  "index 1111111..2222222 100644",
  "--- a/changed.ts",
  "+++ b/changed.ts",
  "@@ -1 +1 @@",
  "-const before = 1;",
  "+const after = 2;",
  "",
].join("\n");

/** Runs the app at `path` with one thread, its workspace, and counters for what must run once. */
async function openAppWithTools(
  thread: FakeThread,
  path: string,
  width = 1600,
  others: ReadonlyArray<FakeThread> = [],
) {
  await using stack = new AsyncDisposableStack();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  useChatPaneStore.setState({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] });
  useClosedViewStore.setState({ entries: [] });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const terminals: TerminalMetadataStreamEvent = {
    type: "snapshot",
    terminals: [
      {
        threadId: thread.id,
        terminalId: TOOL_TERMINAL_ID,
        cwd: "/workspace/render",
        worktreePath: null,
        status: "running",
        pid: 1,
        exitCode: null,
        exitSignal: null,
        hasRunningSubprocess: false,
        label: "Tool shell",
        updatedAt: TOOL_AT,
      },
    ],
  };
  const counts = { diffReads: 0, previewLists: 0, terminalReconciles: 0 };

  stack.use(
    installFakeEnvironment([thread, ...others], { serverBrowser: true, acceptCommands: true }),
  );
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, (input: { readonly relativePath: string }) => {
      const contents = "const fromThreadRef = true;\n";
      return Effect.succeed({
        relativePath: input.relativePath,
        contents,
        byteLength: contents.length,
        truncated: false,
      });
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.filesystemGetMetadata, ({ paths }: { paths: ReadonlyArray<string> }) =>
      Effect.succeed({ entries: paths.map(() => ({ kind: "file" as const })) }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.subscribeVcsStatus, () =>
      Stream.concat(Stream.make(TOOL_GIT_STATUS), Stream.never),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.reviewGetDiffPreview, () =>
      Effect.sync(() => {
        counts.diffReads += 1;
        return {
          cwd: "/workspace/render",
          generatedAt: DateTime.makeUnsafe(TOOL_AT),
          sources: [
            {
              id: "branch",
              kind: "branch-range",
              title: "Branch changes",
              baseRef: "main",
              headRef: "feature",
              diff: TOOL_DIFF,
              diffHash: "diff-1",
              truncated: false,
            },
          ],
        };
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.previewList, () =>
      Effect.sync(() => {
        counts.previewLists += 1;
        return { sessions: [], serverEpoch: "epoch", revision: 0 };
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.subscribeTerminalMetadata, () =>
      Stream.concat(Stream.make(terminals), Stream.never),
    ),
  );
  const { reconcileTerminalSurfaces } = useRightPanelStore.getState();
  useRightPanelStore.setState({
    reconcileTerminalSurfaces: (...args) => {
      counts.terminalReconciles += 1;
      reconcileTerminalSurfaces(...args);
    },
  });
  stack.defer(() => {
    useRightPanelStore.setState({ reconcileTerminalSurfaces });
  });

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    layoutMode: "vscode",
    diffFilesCollapsed: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(width, (width * 5) / 8);
  const editor = stack.use(await openEditorWindow(path));
  return { app: stack.move(), editor, threadRef, counts };
}

/** One page load of the app at `path`, with the history state a reload keeps. */
async function openEditorWindow(path: string, state: { readonly chatPaneFocus?: string } = {}) {
  await using stack = new AsyncDisposableStack();
  const { layout } = await loadVscodeLayout();
  const history = createMemoryHistory({ initialEntries: [path] });
  history.replace(path, state);
  const router = getRouter(history);
  // The app starts both at startup (appInit).
  layout.installChatPaneNavigation(router);
  stack.defer(startWorkspaceFocus(router));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const opened = stack.move();
  return { router, [Symbol.asyncDispose]: () => opened.disposeAsync() };
}

function renderToolTabs(threadRef: ScopedThreadRef, surfaceIds: ReadonlyArray<string>) {
  return render(
    <AppAtomRegistryProvider>
      <div style={{ position: "fixed", inset: 0, zIndex: 100 }}>
        {surfaceIds.map((surfaceId, index) => (
          <div
            key={`${surfaceId}:${String(index)}`}
            data-testid={`tool-${String(index)}`}
            style={{ display: "flex", flexDirection: "column", height: 300 }}
          >
            <ToolTabView
              threadRef={threadRef}
              surfaceId={surfaceId}
              visible
              focused={index === 0}
            />
          </div>
        ))}
      </div>
    </AppAtomRegistryProvider>,
  );
}

const shownCode = (root: ParentNode) =>
  Array.from(root.querySelectorAll("diffs-container"), (host) =>
    Array.from(
      host.shadowRoot?.querySelectorAll("[data-line], [data-title]") ?? [],
      (line) => line.textContent,
    ).join("\n"),
  ).join("\n");

it("draws a file, a diff and a terminal of a thread whose chat is not mounted", async () => {
  const thread = { ...threadWithHistory("thread-tool-only", 1), olderSettled: true as const };
  const { app, threadRef, counts } = await openAppWithTools(thread, "/settings/general");
  await using _app = app;
  const panel = useRightPanelStore.getState();
  panel.openFile(threadRef, "src/tool.ts");
  panel.open(threadRef, "diff");
  panel.openTerminal(threadRef, TOOL_TERMINAL_ID);

  await using screen = await renderToolTabs(threadRef, [
    "file:src/tool.ts",
    "diff",
    `terminal:${TOOL_TERMINAL_ID}`,
  ]);
  const [file, diff, terminal] = [0, 1, 2].map(
    (index) => screen.getByTestId(`tool-${String(index)}`).element() as HTMLElement,
  ) as [HTMLElement, HTMLElement, HTMLElement];

  await vi.waitFor(() => {
    expect(shownCode(file)).toContain("fromThreadRef");
    expect(shownCode(diff)).toContain("const after = 2;");
    expect(terminal.querySelector('[data-terminal-owner="right-panel"]')).not.toBeNull();
  }, FIRST_DRAW);
  expect(document.querySelector("[data-chat-column]")).toBeNull();
  expect(counts).toMatchObject({ previewLists: 1, terminalReconciles: 1 });

  // No composer is mounted, so the mention waits in the thread's draft.
  file.querySelector<HTMLElement>("button")!.focus();
  await userEvent.keyboard("{Alt>}k{/Alt}");
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
      "src/tool.ts",
    ),
  );
});

/**
 * Each group's tab names, the shown one in brackets, the focused group marked with `*`. The app
 * keeps its terminal list across tests, so a terminal shows its own label or only its id.
 */
const shownGroups = (doc: Document = document) =>
  Array.from(doc.querySelectorAll<HTMLElement>("[data-chat-pane]"), (group) => {
    const tabs = Array.from(tabsOf(group).querySelectorAll('[role="tab"]'), (tab) => {
      const shown = tab.cloneNode(true) as Element;
      // A project's initials are its icon.
      for (const icon of shown.querySelectorAll('[aria-hidden="true"]')) icon.remove();
      const name = shown.textContent.replace(TERMINAL_TAB, "Terminal");
      return tab.getAttribute("aria-selected") === "true" ? `[${name}]` : name;
    });
    return `${group.dataset.chatPaneFocused === "true" ? "*" : ""}${tabs.join(" ")}`;
  });
const group = (index: number) => document.querySelectorAll<HTMLElement>("[data-chat-pane]")[index]!;
/** A group's tabs, which are in the title bar for a group at the top edge. */
const tabsOf = (group: HTMLElement) =>
  group.ownerDocument.querySelector<HTMLElement>(
    `[data-chat-pane-tab-bar="${group.dataset.chatPane}"]`,
  )!;

const TABS_CHAT = "Thread thread-tabs";

/** The app's stylesheet for one test: groups have no place or size without it. */
function appStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

/** The app on a chat whose message links a file, sized so clicks reach every group. */
async function openChatWithFileLink() {
  await using stack = new AsyncDisposableStack();
  stack.use(appStyles());
  const history = threadWithHistory("thread-tabs", 1);
  const thread = {
    ...history,
    items: history.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: "See [tool.ts](src/tool.ts:1) for it." }
        : item,
    ),
  };
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  // Clicks only reach what the test browser's own window shows.
  const opened = await openAppWithTools(thread, path, 1120);
  stack.use(opened.app);
  const link = page.getByRole("link", { name: /tool\.ts/ });
  await vi.waitFor(() => expect(link.query()).not.toBeNull(), FIRST_DRAW);
  expect(shownGroups()).toEqual([`*[${TABS_CHAT}]`]);
  return { ...opened, app: stack.move(), link, path };
}

it("opens tools as tabs beside the chat", async () => {
  const { app, link } = await openChatWithFileLink();
  await using _app = app;

  // An empty group lists what it can open, by letter too.
  await userEvent.click(page.getByRole("button", { name: "Chat pane actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Split right" }));
  await vi.waitFor(() => expect(group(1).contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("f");
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[Files]"]));

  // The chat stays live beside it, and its link takes the place of the file list.
  await userEvent.click(link);
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[tool.ts]"]));
  await vi.waitFor(() => expect(shownCode(group(1))).toContain("fromThreadRef"), FIRST_DRAW);

  // The + menu opens in its own group, whichever has the focus.
  await userEvent.click(page.getByRole("button", { name: "Open in this group" }).first());
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  await userEvent.keyboard("d");
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*${TABS_CHAT} [Diff]`, "[tool.ts]"]));
});

it("keeps the tabs and the composer of a 360px group in reach", async () => {
  const { app, threadRef } = await openChatWithFileLink();
  await using _app = app;
  const panels = () => useRightPanelStore.getState();
  await act(() => panels().open(threadRef, "diff"));
  await act(() => panels().openFile(threadRef, "src/a-component-with-a-long-name.ts"));
  await act(() => panels().openFile(threadRef, "src/another-component.ts"));
  await vi.waitFor(() => expect(shownGroups()).toHaveLength(2));
  const width = (index: number) => Math.round(group(index).getBoundingClientRect().width);

  // A double-click on a tab leaves the other groups their smallest width.
  await userEvent.dblClick(page.getByRole("tab", { name: TABS_CHAT }));
  await vi.waitFor(() => expect(width(1)).toBe(360));
  await userEvent.click(page.getByRole("button", { name: "Chat pane actions" }).last());
  await userEvent.click(page.getByRole("menuitemradio", { name: "Diff" }));
  await vi.waitFor(() =>
    expect(shownGroups()[1]).toBe("*[Diff] a-component-with-a-long-name.ts another-component.ts"),
  );

  await userEvent.dblClick(page.getByRole("tab", { name: "Diff" }));
  await vi.waitFor(() => expect(width(0)).toBe(360));
  const footer = group(0).querySelector("[data-chat-composer-footer]")!;
  await vi.waitFor(() => {
    const row = footer.getBoundingClientRect();
    const buttons = Array.from(footer.querySelectorAll("button"))
      .filter((button) => button.checkVisibility({ visibilityProperty: true }))
      .map((button) => button.getBoundingClientRect())
      .toSorted((a, b) => a.left - b.left);
    expect(buttons.length).toBeGreaterThan(2);
    expect(buttons[0]!.left).toBeGreaterThanOrEqual(row.left);
    expect(buttons.at(-1)!.right).toBeLessThanOrEqual(row.right);
    for (const [index, button] of buttons.entries()) {
      if (index > 0) expect(button.left).toBeGreaterThanOrEqual(buttons[index - 1]!.right);
    }
    const model = footer.querySelector("[data-chat-provider-model-picker-label]")!;
    expect(model.scrollWidth).toBeLessThanOrEqual(model.clientWidth);
  });
});

it("gives a terminal tab dragged to an edge its own group", async () => {
  const { app, threadRef } = await openChatWithFileLink();
  await using _app = app;
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await act(() => useRightPanelStore.getState().openTerminal(threadRef, TOOL_TERMINAL_ID));
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*Diff [Terminal]"]));
  const target = group(1).getBoundingClientRect();
  const tab = page.getByRole("tab", { name: TERMINAL_TAB }).element();
  const from = tab.getBoundingClientRect();
  const pointer = (on: EventTarget, type: string, x: number, y: number) =>
    on.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
        button: type === "pointermove" ? -1 : 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  const edge = [target.left + target.width / 2, target.bottom - 20] as const;
  pointer(tab, "pointerdown", from.left + 20, from.top + 10);
  pointer(document, "pointermove", from.left + 40, from.top + 60);
  pointer(document, "pointermove", ...edge);
  await vi.waitFor(() => expect(group(1).dataset.chatPaneDrop).toBe("down"));
  pointer(document, "pointerup", ...edge);
  await vi.waitFor(() =>
    expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "[Diff]", "*[Terminal]"]),
  );
  await vi.waitFor(
    () => expect(document.querySelectorAll('[data-terminal-owner="right-panel"]')).toHaveLength(1),
    FIRST_DRAW,
  );
});

it("opens a tab's menu for a right-click on it, not for one on the title bar", async () => {
  const { app } = await openChatWithFileLink();
  await using _app = app;
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[${TABS_CHAT}]`]));
  const tab = tabsOf(group(0)).querySelector<HTMLElement>('[role="tab"]')!;
  await userEvent.click(tab);
  tab.focus();
  // As Windows sends it: to what has the focus, with no press on the tab.
  const strayed = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: -1 });
  await act(() => void tab.dispatchEvent(strayed));
  expect(strayed.defaultPrevented).toBe(true);
  expect(page.getByText("Close others").query()).toBeNull();
  await userEvent.click(tab, { button: "right" });
  await expect.element(page.getByText("Close others")).toBeVisible();
});

it("closes the other tabs of a group from a tab's menu after asking once", async () => {
  const { app, threadRef } = await openChatWithFileLink();
  await using _app = app;
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await act(() => useRightPanelStore.getState().openTerminal(threadRef, TOOL_TERMINAL_ID));
  await act(() => useRightPanelStore.getState().openTerminal(threadRef, "term-other"));
  const all = [`[${TABS_CHAT}]`, "*Diff Terminal [term-other]"];
  await vi.waitFor(() => expect(shownGroups()).toEqual(all));
  // The new terminal takes the keyboard once it draws.
  await vi.waitFor(
    () => expect(document.activeElement?.closest("[data-terminal-owner]")).not.toBeNull(),
    FIRST_DRAW,
  );
  const closeOthers = async () => {
    tabsOf(group(1)).querySelector<HTMLElement>('[role="tab"]')!.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await userEvent.click(page.getByText("Close others"));
  };
  const answer = async (which: "first" | "last") => {
    const question = page.getByRole("alertdialog");
    await vi.waitFor(() =>
      expect(question.element().textContent).toMatch(/^Close 2 terminals.*"term-other"/),
    );
    await userEvent.click(question.getByRole("button")[which]());
    await vi.waitFor(() => expect(question.query()).toBeNull());
  };

  await closeOthers();
  await answer("first");
  expect(shownGroups()).toEqual(all);

  await closeOthers();
  await answer("last");
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[Diff]"]));
});

it("closes only the focused group's shown tab, wherever the keyboard is, and reopens it", async () => {
  const { app, threadRef, link } = await openChatWithFileLink();
  await using _app = app;
  await userEvent.click(link);
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[tool.ts]"]));
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await act(() => useRightPanelStore.getState().openTerminal(threadRef, TOOL_TERMINAL_ID));
  await vi.waitFor(() =>
    expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*tool.ts Diff [Terminal]"]),
  );
  const close = () => userEvent.keyboard("{Control>}w{/Control}");
  const reopen = () => userEvent.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");

  // From inside a terminal, after asking.
  await vi.waitFor(
    () => expect(document.activeElement?.closest("[data-terminal-owner]")).not.toBeNull(),
    FIRST_DRAW,
  );
  await close();
  await userEvent.click(page.getByRole("alertdialog").getByRole("button").last());
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*tool.ts [Diff]"]));

  // From inside the file editor.
  await userEvent.click(page.getByRole("tab", { name: "tool.ts" }));
  await vi.waitFor(() => expect(shownCode(group(1))).toContain("fromThreadRef"), FIRST_DRAW);
  await userEvent.click(group(1).querySelector("diffs-container")!);
  await close();
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[Diff]"]));
  await reopen();
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[tool.ts] Diff"]));

  // From inside the composer.
  await userEvent.click(page.getByTestId("composer-editor"));
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[${TABS_CHAT}]`, "[tool.ts] Diff"]));
  await close();
  await vi.waitFor(() => expect(shownGroups()).toEqual(["*[tool.ts] Diff"]));
  await reopen();
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[${TABS_CHAT}]`, "[tool.ts] Diff"]));
});

it("gives a window its own tabs, takes tabs dragged to it, and returns them when it closes", async () => {
  const { app, threadRef } = await openChatWithFileLink();
  await using _app = app;
  const writes: string[] = [];
  using _writes = answerRpc(
    WS_METHODS.projectsWriteFile,
    (input: { readonly relativePath: string; readonly contents: string }) =>
      Effect.sync(() => {
        writes.push(input.contents);
        return { relativePath: input.relativePath };
      }),
  );
  using _reads = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { readonly relativePath: string }) =>
      Effect.sync(() => {
        const contents = writes.at(-1) ?? "const fromThreadRef = true;\n";
        return { relativePath, contents, byteLength: contents.length, truncated: false };
      }),
  );
  const toolTab = (surfaceId: string) => ({ kind: "tool", threadRef, surfaceId }) as const;
  const windows = () => useThreadPopoutStore.getState().popouts.map((popout) => popout.window);
  using _windows = { [Symbol.dispose]: closeAllThreadPopouts };
  const terminals = () =>
    [document, ...windows().map((view) => view.document)].map(
      (doc) => doc.querySelectorAll('[data-terminal-owner="right-panel"]').length,
    );
  const panel = useRightPanelStore.getState();
  await act(() => panel.openFile(threadRef, "src/tool.ts"));
  await vi.waitFor(() => expect(shownCode(group(1))).toContain("fromThreadRef"), FIRST_DRAW);
  const editor = () => group(1).querySelector("diffs-container")!;
  await vi.waitFor(
    () => expect(editor().shadowRoot!.querySelector('[contenteditable="true"]')).not.toBeNull(),
    FIRST_DRAW,
  );
  await userEvent.click(editor());
  await userEvent.keyboard("edited");
  await vi.waitFor(() => expect(shownCode(group(1))).toContain("edited"));
  await act(() => panel.openTerminal(threadRef, TOOL_TERMINAL_ID));
  const all = [`[${TABS_CHAT}]`, "*tool.ts [Terminal]"];
  await vi.waitFor(() => expect(shownGroups()).toEqual(all));
  await vi.waitFor(() => expect(terminals()).toEqual([1]), FIRST_DRAW);

  await act(() => moveTabToNewWindow(toolTab(`terminal:${TOOL_TERMINAL_ID}`)));
  await vi.waitFor(() => expect(terminals()).toEqual([0, 1]), FIRST_DRAW);
  expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[tool.ts]"]);
  // Asking for it again shows its window, not a second terminal.
  await act(() => panel.openTerminal(threadRef, TOOL_TERMINAL_ID));
  expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*[tool.ts]"]);
  const [view] = windows() as [Window];
  await vi.waitFor(() => expect(view.document.title).toMatch(TERMINAL_TAB));

  // A file dropped on the window's tabs keeps the edit made here.
  const tab = page.getByRole("tab", { name: /tool\.ts/ }).element();
  const from = tab.getBoundingClientRect();
  const strip = view.document.querySelector('[data-chat-pane-tabs] [role="tab"]')!;
  const to = strip.getBoundingClientRect();
  const side = Math.max(0, (view.outerWidth - view.innerWidth) / 2);
  const top = Math.max(0, view.outerHeight - view.innerHeight - side);
  const drag = (on: EventTarget, type: string, point: Partial<PointerEventInit>) =>
    on.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
        button: type === "pointermove" ? -1 : 0,
        buttons: type === "pointerup" ? 0 : 1,
        view: window,
        ...point,
      }),
    );
  // Outside this window, over the left half of the other one's first tab.
  const over = {
    clientX: -5000,
    clientY: -5000,
    screenX: Math.round(view.screenX + side + to.left + 4),
    screenY: Math.round(view.screenY + top + to.top + 4),
  };
  drag(tab, "pointerdown", { clientX: from.left + 20, clientY: from.top + 10 });
  drag(document, "pointermove", over);
  await vi.waitFor(() =>
    expect(view.document.querySelector('[data-chat-pane-insert="before"]')).not.toBeNull(),
  );
  await act(() => void drag(document, "pointerup", over));
  await vi.waitFor(() => {
    expect(shownGroups()).toEqual([`*[${TABS_CHAT}]`]);
    expect(shownGroups(view.document)).toEqual(["*[tool.ts] Terminal"]);
    expect(shownCode(view.document)).toContain("edited");
    expect(writes.at(-1)).toContain("edited");
  }, FIRST_DRAW);
  // The keyboard goes with the tab.
  await vi.waitFor(() =>
    expect(view.document.activeElement?.closest('[data-workspace-area="panel"]')).not.toBeNull(),
  );
  await act(() => view.close());
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*${TABS_CHAT} [tool.ts] Terminal`]));
  expect(windows()).toEqual([]);
});

it("opens one window for a saved one when the layout restarts while it opens", async () => {
  const chat = (id: string) =>
    ({ kind: "server", threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id)) }) as const;
  const layout = openChatTab(EMPTY_CHAT_PANE_LAYOUT, chat("restart-main"), "pinned");
  const saved = openPaneWindow({ layout, windows: [] }, chat("restart-other"), null);
  useChatPaneStore.setState(saved);
  using _layouts = {
    [Symbol.dispose]: () =>
      useChatPaneStore.setState({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] }),
  };
  using open = vi.spyOn(window, "open");
  const opened = () => open.mock.results.map(({ value }) => value as Window);
  const start = () =>
    startPaneWindows(
      () => null,
      () => {},
    );
  // The first stop comes before the native window exists, the second while it gets ready.
  start()();
  const stop = start();
  await vi.waitFor(() => expect(opened()).toHaveLength(1));
  stop();
  using _windows = { [Symbol.dispose]: start() };
  await vi.waitFor(() => expect(useThreadPopoutStore.getState().popouts).toHaveLength(1));
  await vi.waitFor(() => expect(opened().filter((view) => !view.closed)).toHaveLength(1));
  expect(useChatPaneStore.getState()).toMatchObject(saved);
});

it("opens the palette in the window with the keyboard, for the chat that window is on", async () => {
  using _styles = appStyles();
  const [shown, moved] = [
    threadWithHistory("palette-main", 1),
    threadWithHistory("palette-other", 1),
  ];
  const { app } = await openAppWithTools(shown, `/${ENVIRONMENT_ID}/${shown.id}`, 1120, [moved]);
  await using _app = app;
  using _windows = { [Symbol.dispose]: closeAllThreadPopouts };
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[Thread ${shown.id}]`]), FIRST_DRAW);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, moved.id);
  await act(() => moveTabToNewWindow({ kind: "server", threadRef }));
  const view = await vi.waitFor(() => {
    const [popout] = useThreadPopoutStore.getState().popouts;
    expect(popout && shownGroups(popout.window.document)).toEqual([`*[Thread ${moved.id}]`]);
    return popout!.window;
  }, FIRST_DRAW);
  // Each window has a composer of its own: a reply here must not go to the other chat's draft.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  const replyTo = (id: ThreadId) =>
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))?.replyTo;
  await vi.waitFor(() => expect(replyTo(shown.id)).toBeTruthy());
  expect(replyTo(moved.id)).toBeFalsy();

  // A tool of the chat has the focus, as when the user reads its diff.
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain("*[Diff]"));

  const { KeyboardEvent: ViewKeyboardEvent } = view as unknown as typeof window;
  const press = (key: string, init: KeyboardEventInit = {}) =>
    act(
      () =>
        void (view.document.activeElement ?? view.document.body).dispatchEvent(
          new ViewKeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
        ),
    );
  const mod = navigator.platform.startsWith("Mac") ? { metaKey: true } : { ctrlKey: true };
  // A new chat opens where its key was pressed.
  await press("o", { code: "KeyO", shiftKey: true, ...mod });
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain("[New thread]"));
  expect(shownGroups()).toEqual([`*[Thread ${shown.id}]`]);
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain("[Diff]"));

  await press("k", { code: "KeyK", ...mod });
  const archive = await vi.waitFor(() => {
    const row = [...view.document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent.includes("Archive"),
    );
    expect(row).toBeDefined();
    return row!;
  });
  expect(document.querySelector("[data-command-palette]")).toBeNull();
  await act(() => archive.click());
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.archive")).toEqual([
      expect.objectContaining({ threadId: moved.id }),
    ]),
  );
});

it("opens a chat's later tools in the window it moved to, and leaves the main one alone", async () => {
  const { app, threadRef, editor } = await openChatWithFileLink();
  await using _app = app;
  using _windows = { [Symbol.dispose]: closeAllThreadPopouts };
  const { href } = editor.router.history.location;
  await act(() => moveTabToNewWindow({ kind: "server", threadRef }));
  const view = await vi.waitFor(() => {
    const [popout] = useThreadPopoutStore.getState().popouts;
    expect(popout && shownGroups(popout.window.document)).toEqual([`*[${TABS_CHAT}]`]);
    return popout!.window;
  }, FIRST_DRAW);
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain("[Diff]"));
  expect(shownGroups()).toEqual(["*"]);

  // Going to the chat from the main window shows it where it is.
  await act(() =>
    editor.router.navigate({ to: "/$environmentId/$threadId", params: { ...threadRef } }),
  );
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain(`*[${TABS_CHAT}]`));
  expect(shownGroups()).toEqual(["*"]);
  expect(editor.router.history.location.href).toBe(href);

  await act(() => view.close());
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[${TABS_CHAT}] Diff`]));
});

it("shows the same tabs and focused tool after a reload", async () => {
  const { app, threadRef, path, editor } = await openChatWithFileLink();
  await using _app = app;
  await act(() => useRightPanelStore.getState().openFile(threadRef, "src/tool.ts"));
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*tool.ts [Diff]"]));
  const { state } = editor.router.history.location;
  await editor[Symbol.asyncDispose]();
  await useChatPaneStore.persist.rehydrate();
  await using _reloaded = await openEditorWindow(path, state);
  await vi.waitFor(() => expect(shownGroups()).toEqual([`[${TABS_CHAT}]`, "*tool.ts [Diff]"]));
});

it("runs a thread's shared work once while its chat and several of its tools are mounted", async () => {
  // The diff that the test before read is kept for a while, and this thread would share it.
  appAtomRegistry.reset();
  const thread = threadWithHistory("thread-tool-shared", 1);
  const { app, threadRef, counts } = await openAppWithTools(
    thread,
    `/${ENVIRONMENT_ID}/${thread.id}`,
  );
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for thread-tool-shared.")).toBeVisible();
  const panel = useRightPanelStore.getState();
  panel.openTerminal(threadRef, TOOL_TERMINAL_ID);
  panel.open(threadRef, "diff");
  await vi.waitFor(() => expect(shownCode(document)).toContain("const after = 2;"), FIRST_DRAW);

  await using screen = await renderToolTabs(threadRef, ["diff", "diff"]);
  await vi.waitFor(() => {
    for (const index of [0, 1]) {
      const tool = screen.getByTestId(`tool-${String(index)}`).element();
      expect(shownCode(tool)).toContain("const after = 2;");
    }
  }, FIRST_DRAW);
  expect(counts).toEqual({ diffReads: 1, previewLists: 1, terminalReconciles: 1 });
});

function RevisionReader() {
  const visit = useWorkspaceVisit({
    threadKey: "environment-render:thread-visit",
    unloaded: true,
    detailRef: null,
  });
  return <output>{useThreadWorkspaceRevision({ detailRef: null, visit })}</output>;
}

it("reads a thread's workspace under one revision until its last reader leaves", async () => {
  await using screen = await render(<RevisionReader key="chat" />);
  const revisions = () =>
    Array.from(screen.container.querySelectorAll("output"), (reader) => reader.textContent);
  const [first] = revisions();
  expect(first).toBeTruthy();

  // A tool joins the chat, then the chat leaves; neither starts a second round of reads.
  await screen.rerender([<RevisionReader key="chat" />, <RevisionReader key="tool" />]);
  expect(revisions()).toEqual([first, first]);
  await screen.rerender([<RevisionReader key="tool" />]);
  expect(revisions()).toEqual([first]);

  await screen.rerender(null);
  await screen.rerender(<RevisionReader key="chat" />);
  expect(revisions()).not.toEqual([first]);
});

it("shows one thread in the main window and in a workspace, each with its own list and tabs", async () => {
  using _styles = appStyles();
  const [shared, other] = [
    threadWithHistory("space-shared", 2),
    threadWithHistory("space-other", 1),
  ];
  const { app, threadRef } = await openAppWithTools(
    shared,
    `/${ENVIRONMENT_ID}/${shared.id}`,
    1120,
    [other],
  );
  await using _app = app;
  using _windows = { [Symbol.dispose]: closeAllThreadPopouts };
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*[Thread ${shared.id}]`]), FIRST_DRAW);
  // The app reads its saved workspaces at start; a missing one closes no window before that.
  appAtomRegistry.set(everywhereLoadedAtom, true);
  const id = createWorkspace({
    name: "Tabs",
    projects: [{ key: `folder/${PROJECT_ID}`, name: "render", copies: [] }],
  });
  const openWindow = async () => {
    await act(() => openWorkspaceWindow(id));
    return vi.waitFor(() => {
      const [popout] = useThreadPopoutStore.getState().popouts;
      expect(popout?.window.document.querySelector("[data-app-sidebar]")).toBeTruthy();
      expect(popout!.window.document.title).toMatch(/^Tabs – /);
      return popout!.window;
    }, FIRST_DRAW);
  };
  const view = await openWindow();
  const clickRow = (doc: Document, thread: FakeThread) =>
    act(() => {
      const row = [...doc.querySelectorAll<HTMLElement>("[data-sidebar-row]")].find((entry) =>
        entry.textContent.includes(thread.title),
      )!;
      (row.querySelector<HTMLElement>("a, button, [role=button]") ?? row).click();
    });
  // Opening it there opens nothing here, and the other way round.
  await clickRow(view.document, other);
  await vi.waitFor(() => expect(shownGroups(view.document)).toEqual([`*[Thread ${other.id}]`]));
  expect(shownGroups()).toEqual([`*[Thread ${shared.id}]`]);
  await clickRow(view.document, shared);
  const editorIn = (doc: Document) =>
    doc.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
  await vi.waitFor(() => {
    expect(shownGroups(view.document)).toEqual([`*[Thread ${shared.id}]`]);
    expect(editorIn(view.document)).toBeTruthy();
  }, FIRST_DRAW);
  expect(shownGroups()).toEqual([`*[Thread ${shared.id}]`]);

  // A click on its tab shows it there, with the main window left on what it shows.
  const oneTabEach = useChatPaneStore.getState();
  await clickRow(document, other);
  const both = `Thread ${shared.id} [Thread ${other.id}]`;
  await vi.waitFor(() => expect(shownGroups()).toEqual([`*${both}`]));
  await act(() =>
    useChatPaneStore.setState((state) => ({
      windows: state.windows.map((entry) => ({
        ...entry,
        layout: openChatTab(
          entry.layout,
          { kind: "server", threadRef: scopeThreadRef(ENVIRONMENT_ID, other.id) },
          "pinned",
        ),
      })),
    })),
  );
  await vi.waitFor(() => expect(shownGroups(view.document)).toEqual([`*${both}`]));
  await act(() =>
    view.document.querySelector<HTMLElement>('[data-chat-pane-tab-bar] [role="tab"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(shownGroups(view.document)).toEqual([`*[Thread ${shared.id}] Thread ${other.id}`]),
  );
  expect(shownGroups()).toEqual([`*${both}`]);

  // Files dropped on a row there reach the message of that session.
  const row = [...view.document.querySelectorAll<HTMLElement>("[data-sidebar-row]")].find((entry) =>
    entry.textContent.includes(other.title),
  )!;
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
  await act(
    () =>
      void row.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
      ),
  );
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore
        .getState()
        .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, other.id))
        ?.files.map((file) => file.name),
    ).toEqual(["dropped.txt"]),
  );
  expect(shownGroups()).toEqual([`*${both}`]);
  await clickRow(document, shared);
  await act(() => useChatPaneStore.setState(oneTabEach));

  await act(() => useComposerDraftStore.getState().setPrompt(threadRef, "one text"));
  await vi.waitFor(() =>
    expect([document, view.document].map((doc) => editorIn(doc).textContent)).toEqual([
      "one text",
      "one text",
    ]),
  );
  // A tool opens in the window that asks, also when the other one has it.
  const use = (win: Window) =>
    act(() => void win.dispatchEvent(new (win as unknown as typeof window).Event("focus")));
  await use(view);
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups(view.document).join(" ")).toContain("*[Diff]"));
  expect(shownGroups()).toEqual([`*[Thread ${shared.id}]`]);
  await use(window);
  await act(() => useRightPanelStore.getState().open(threadRef, "diff"));
  await vi.waitFor(() => expect(shownGroups().join(" ")).toContain("*[Diff]"));
  expect(shownGroups(view.document)).toEqual([`*[Thread ${shared.id}]`]);

  // One shell gets one drawer; the other window offers to bring it over.
  await act(() => useTerminalUiStateStore.getState().setTerminalOpen(threadRef, true));
  const drawers = () =>
    [document, view.document].map(
      (doc) => doc.querySelectorAll('[data-terminal-owner="drawer"]').length,
    );
  await vi.waitFor(() => expect(drawers()).toEqual([1, 0]), FIRST_DRAW);
  await act(() =>
    [...view.document.querySelectorAll("button")]
      .find((button) => button.textContent === "Show here")!
      .click(),
  );
  await vi.waitFor(() => expect(drawers()).toEqual([0, 1]), FIRST_DRAW);
  await act(() => useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false));

  // Both windows host the thread's dialogs; only the one it was opened in shows it.
  const dialogs = () =>
    [document, view.document].map((doc) => doc.querySelectorAll('[role="alertdialog"]').length);
  for (const [win, shown] of [
    [view, [0, 1]],
    [window, [1, 0]],
  ] as const) {
    await use(win);
    await act(() => openBranchRestoreConfirm(scopedThreadKey(threadRef)));
    await vi.waitFor(() => expect(dialogs()).toEqual(shown));
  }
  await act(() => dismissChatOverlays(scopedThreadKey(threadRef)));

  // Hiding a thread there leaves the main window's list alone.
  const lists = (thread: FakeThread) =>
    [document, view.document].map((doc) =>
      [...doc.querySelectorAll("[data-sidebar-row]")].some((row) =>
        row.textContent.includes(thread.title),
      ),
    );
  expect(lists(other)).toEqual([true, true]);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, other.id));
  await act(() => editWorkspace(id, { kind: "hideThread", threadKey }));
  await vi.waitFor(() => expect(lists(other)).toEqual([true, false]));

  // Closing it keeps its tabs for the next time and gives none to the main window.
  const before = shownGroups();
  await act(() => view.close());
  await vi.waitFor(() => expect(useThreadPopoutStore.getState().popouts).toEqual([]));
  expect(shownGroups()).toEqual(before);
  const again = await openWindow();
  await vi.waitFor(() => expect(shownGroups(again.document)).toEqual([`*[Thread ${shared.id}]`]));
  const sharedKey = scopedThreadKey(threadRef);
  await act(() => editWorkspace(id, { kind: "hideThread", threadKey: sharedKey }));
  await vi.waitFor(() => expect(shownGroups(again.document).join()).not.toContain(shared.id));
  expect(shownGroups()).toEqual(before);
  await act(() => deleteWorkspace(id));
  await vi.waitFor(() => expect(useThreadPopoutStore.getState().popouts).toEqual([]));
  expect(shownGroups()).toEqual(before);
});

it("a confirmed sidebar rename shows the new title while the server is saving it", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("rename-pending", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.metadata.update",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const row = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      `[role="button"][data-sidebar-row="${threadKey}"]`,
    );
    expect(element).not.toBeNull();
    return element!;
  });
  await userEvent.click(page.elementLocator(row));
  await userEvent.keyboard("{F2}");
  const input = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>(
      `[data-sidebar-row="${threadKey}"] input`,
    );
    expect(element).toHaveFocus();
    return element!;
  });
  await userEvent.fill(page.elementLocator(input), "Deployment tasks");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.metadata.update"),
  );

  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"] input`)).toBeNull(),
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).toContain(
    "Deployment tasks",
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).not.toContain(
    thread.title,
  );
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `t3` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installFakeEnvironment([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.t3.codes/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [run] };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds; the count starts after it.
  command("warm-up", 2, "running");
  command("warm-up", 2, "completed");
  await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  for (const [index, id] of ["first", "second"].entries()) {
    command(id, index + 3, "running");
    command(id, index + 3, "completed");
  }
  await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  await expect.element(page.getByText("Ran ls")).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});
