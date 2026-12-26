import { RegistryContext } from "@effect/atom-react";
import {
  type EnvironmentThreadState,
  EMPTY_ENVIRONMENT_THREAD_STATE,
} from "@t3tools/client-runtime/state/threads";
import { RunId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createRef, Profiler, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT as ATTACHMENT_ONLY_PROMPT } from "@t3tools/shared/composerContextReferences";
import { act, render as renderUi } from "../../../test/render";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import {
  QueuedRunsControl,
  type QueuedRunsControlHandle,
  QUEUED_LIST_OPEN_STORAGE_KEY,
} from "./QueuedRunsControl";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  workflow: null as unknown,
  commandResult: undefined as unknown,
  commandCalls: 0,
}));

vi.mock(import("@t3tools/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShell: ((target: { readonly environmentId: string } | null) =>
    target === null || target.environmentId === "environment:linked"
      ? null
      : { title: "Release lead" }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentLabel: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? "Linked" : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

// Model mention chips read the environment's provider models from its server config.
vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    environment: { platform: { os: "linux" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => config) as never,
    },
  };
});

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async () => {
    state.commandCalls += 1;
    return state.commandResult;
  }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

function setup() {
  state.workflow = null;
  state.commandResult = undefined;
  state.commandCalls = 0;
  localStorage.removeItem(QUEUED_LIST_OPEN_STORAGE_KEY);
}

function queuedRun(id: string, text: string) {
  return {
    run: { id: RunId.make(`run:${id}`), userMessageId: `message:${id}` },
    text,
    attachments: [],
    stopBlocksPromotion: false,
  };
}

function setupQueue(...texts: ReadonlyArray<string>) {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: texts.map((text, index) => queuedRun(String(index + 1), text)),
  };
}

const baseProps = {
  canOperateThread: true,
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

it("keeps the send shortcut without sending while editing the first queued message", async () => {
  setup();
  // Moving a message is a row action, so the list is open.
  localStorage.setItem(QUEUED_LIST_OPEN_STORAGE_KEY, "true");
  const firstRunId = RunId.make("run:first");
  const secondRunId = RunId.make("run:second");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: firstRunId, userMessageId: "message:first" },
        text: "First follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
      {
        run: { id: secondRunId, userMessageId: "message:second" },
        text: "Second follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref, editingRunId: firstRunId });

  await expect.element(page.getByText("First follow up", { exact: true })).toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(true);
  expect(state.commandCalls).toBe(0);

  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} editingRunId={secondRunId} />);
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.commandCalls).toBe(1);
  const moveDown = page.getByRole("button", { name: "Move down" });
  await expect.element(moveDown).toBeEnabled();
  await screen.rerender(<QueuedRunsControl {...baseProps} canOperateThread={false} />);
  await expect.element(moveDown).not.toBeInTheDocument();
});

it("shows a queued code fragment with its first line's indentation", async () => {
  setup();
  localStorage.setItem(QUEUED_LIST_OPEN_STORAGE_KEY, "true");
  const fragment = "  retries: 3\n  timeout: 30";
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:indented"), userMessageId: "message:indented" },
        text: fragment,
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  await using _screen = await renderQueue();

  const row = page.getByRole("button", { name: "retries: 3", exact: true });
  await row.click();
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  const bodyId = row.element().getAttribute("aria-controls") ?? "";
  expect(document.getElementById(bodyId)?.textContent).toBe(fragment);
});

it("folds to a count and the next message, and remembers when it is opened", async () => {
  setupQueue("Check the Windows build\nand the installer size", "Add the glass alias", "Rerun");
  {
    await using _screen = await renderQueue();
    const toggle = page.getByRole("button", { name: "3 queued" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("Next:")).toBeVisible();
    await expect.element(page.getByText("Check the Windows build", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Send now" })).toBeVisible();
    await expect.element(page.getByText("Add the glass alias")).not.toBeInTheDocument();

    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(page.getByRole("listitem", { name: "Queued message 2 of 3, not sent" }))
      .toBeVisible();
    await expect.element(page.getByText("Next:")).not.toBeInTheDocument();
  }
  // Another thread mounts the queue afresh and finds it open.
  await using _screen = await renderQueue();
  await expect
    .element(page.getByRole("button", { name: "3 queued" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Add the glass alias")).toBeVisible();
});

it("opens a row in place to show its full text", async () => {
  setupQueue("Check the Windows build\nand tell me if the installer size changed", "Rerun");
  localStorage.setItem(QUEUED_LIST_OPEN_STORAGE_KEY, "true");
  await using _screen = await renderQueue();
  const row = page.getByRole("button", { name: "Check the Windows build", exact: true });
  await expect
    .element(page.getByText("tell me if the installer size changed"))
    .not.toBeInTheDocument();

  await row.click();
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText(/and tell me if the installer size changed/)).toBeVisible();

  await row.click();
  await expect.element(page.getByText(/installer size changed/)).not.toBeInTheDocument();
});

it("sends, edits and removes from the open list", async () => {
  setupQueue("First follow up", "Second follow up");
  localStorage.setItem(QUEUED_LIST_OPEN_STORAGE_KEY, "true");
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ onEditQueuedRun });
  const second = page.getByRole("listitem", { name: "Queued message 2 of 2, not sent" });

  await second.getByRole("button", { name: "Send now" }).click();
  await expect.poll(() => state.commandCalls).toBe(1);

  await second.getByRole("button", { name: "Edit queued message" }).click();
  expect(onEditQueuedRun).toHaveBeenCalledWith({
    runId: "run:2",
    messageId: "message:2",
    text: "Second follow up",
    attachments: [],
  });

  await second.getByRole("button", { name: "Remove queued message" }).click();
  await expect.poll(() => state.commandCalls).toBe(2);
});

it("opens the list when the edit shortcut picks the latest message", async () => {
  setupQueue("First follow up", "Second follow up");
  const ref = createRef<QueuedRunsControlHandle>();
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ ref, onEditQueuedRun });
  const toggle = page.getByRole("button", { name: "2 queued" });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");

  await act(async () => {
    expect(ref.current?.editLatest(false)).toBe(true);
  });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expect(onEditQueuedRun).toHaveBeenCalledWith(expect.objectContaining({ runId: "run:2" }));
});

it("names a guest, agent or automation sender on the folded next message", async () => {
  setup();
  const withMessage = (id: string, text: string, message: Record<string, unknown>) => ({
    ...queuedRun(id, text),
    message: { role: "user", text, ...message },
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      withMessage("1", "Looks good to me", {
        context: { guest: { name: "Dana", text: "Looks good to me" } },
      }),
    ],
  };
  {
    await using _screen = await renderQueue();
    await expect.element(page.getByText("Next:")).toBeVisible();
    await expect.element(page.getByText(/^Dana/)).toBeVisible();
    await expect.element(page.getByText("(guest)")).toBeInTheDocument();
    await expect.element(page.getByText("Looks good to me", { exact: true })).toBeVisible();
  }
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [withMessage("2", "Rebase onto main", { createdBy: "agent" })],
  };
  {
    await using _screen = await renderQueue();
    await expect.element(page.getByText("Agent", { exact: true })).toBeVisible();
  }
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [withMessage("3", "Check the nightly", { scheduledTaskId: "task:webhook" })],
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText("Automation", { exact: true })).toBeVisible();
});

it("labels a queued message that only has files", async () => {
  setup();
  const attachment = (id: string, type: "file" | "image") => ({
    type,
    id,
    name: `${id}.${type === "image" ? "png" : "pdf"}`,
    mimeType: type === "image" ? "image/png" : "application/pdf",
    sizeBytes: 1,
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        ...queuedRun("1", ATTACHMENT_ONLY_PROMPT),
        attachments: [attachment("spec", "file"), attachment("notes", "file")],
      },
      {
        ...queuedRun("2", ATTACHMENT_ONLY_PROMPT),
        attachments: [attachment("shot", "image"), attachment("brief", "file")],
      },
    ],
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText("2 files", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "2 queued" }).click();
  await expect.element(page.getByRole("button", { name: "2 files" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "2 attachments" })).toBeVisible();
});

it("shows model mentions in a queued message as chips", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:mention"), userMessageId: "message:mention" },
        text: "Compare with model:codex/gpt-6.1 next",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText("Compare with gpt-6.1 next")).toBeVisible();
  await page.getByRole("button", { name: "1 queued" }).click();
  await page.getByRole("button", { name: "Compare with gpt-6.1 next" }).click();

  await expect
    .element(page.getByRole("button", { name: "Model GPT-6.1. Show details" }))
    .toBeVisible();
});
