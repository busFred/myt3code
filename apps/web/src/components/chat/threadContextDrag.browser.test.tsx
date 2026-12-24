import { memo, useRef } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createPortal } from "react-dom";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { AnyRouter } from "@tanstack/react-router";
import { act, render } from "../../../test/render";
import { dropChatPaneTab, hasRoomForDrop } from "../../chatPaneActions";
import { EMPTY_CHAT_PANE_LAYOUT, openChatTab, openPaneWindow } from "../../chatPaneLayout.logic";
import { useChatPaneStore } from "../../chatPaneStore";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { installChatPaneNavigation } from "../../toolTabBridge";
import { type PanePopout, useThreadPopoutStore } from "../../threadPopoutStore";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
  startChatPaneTabDrag,
  THREAD_CONTEXT_DROP_EVENT,
  threadContextDropTargetProps,
  useThreadContextDrop,
} from "./threadContextDrag";

const ENVIRONMENT_ID = "environment-local" as EnvironmentId;

// ChatComposer is memoized and reused across thread navigation; each render's
// drop callback must write into the draft of the thread it last rendered.
const ComposerDropTarget = memo(function ComposerDropTarget({
  draftKey,
  drafts,
}: {
  draftKey: string;
  drafts: Map<string, Array<ThreadId>>;
}) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  useThreadContextDrop(targetRef, ENVIRONMENT_ID, draftKey, (refs, isActive) => {
    if (!isActive()) return;
    drafts.get(draftKey)?.push(...refs.map((ref) => ref.threadId));
  });
  return <div data-drop-target ref={targetRef} />;
});

describe("useThreadContextDrop", () => {
  it("drops into the last rendered thread's draft when the memoized target is reused", async () => {
    const drafts = new Map<string, Array<ThreadId>>([
      ["thread-a", []],
      ["thread-b", []],
    ]);

    await using screen = await render(<ComposerDropTarget draftKey="thread-a" drafts={drafts} />);
    await screen.rerender(<ComposerDropTarget draftKey="thread-b" drafts={drafts} />);

    const dropped: ScopedThreadRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };
    const target = screen.container.querySelector("[data-drop-target]");
    expect(target).not.toBeNull();
    await act(() => {
      target!.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: [dropped] }));
    });

    expect(drafts.get("thread-b")).toEqual(["thread-dropped"]);
    expect(drafts.get("thread-a")).toEqual([]);
  });

  it("reserves the bottom edge for splitting even over the composer, also under a desktop page", async () => {
    await using screen = await render(
      <div
        data-chat-pane="1"
        style={{ position: "fixed", left: 32, top: 32, width: 400, height: 200 }}
      >
        <div {...threadContextDropTargetProps()} style={{ position: "absolute", inset: 0 }} />
        {/* A desktop page's layer covers its group without being inside it. */}
        {createPortal(
          <div
            data-preview-viewport="page"
            style={{ position: "fixed", left: 32, top: 32, width: 400, height: 200, zIndex: 30 }}
          />,
          document.body,
        )}
      </div>,
    );
    using _drag = { [Symbol.dispose]: endThreadContextDrag };
    const pane = screen.container.querySelector("[data-chat-pane]")!;
    const composer = pane.querySelector("[data-thread-context-drop]")!;
    const onDrop = vi.fn();
    composer.addEventListener(THREAD_CONTEXT_DROP_EVENT, onDrop);
    const refs: ScopedThreadRef[] = [
      { environmentId: ENVIRONMENT_ID, threadId: "thread-dropped" as ThreadId },
    ];
    const rect = pane.getBoundingClientRect();
    const edge = { x: rect.left + rect.width / 2, y: rect.bottom - 22, screenX: 0, screenY: 0 };
    const inside = { ...edge, y: rect.bottom - 26 };
    const label = { title: "Thread", count: 1 };

    moveThreadContextDrag(edge, label, refs[0]);
    expect(pane.getAttribute("data-chat-pane-drop")).toBe("down");
    expect(dropThreadContext(edge, refs, true)).toBe(true);
    expect(onDrop).not.toHaveBeenCalled();

    moveThreadContextDrag(inside, label, refs[0]);
    expect(pane.hasAttribute("data-chat-pane-drop")).toBe(false);
    expect(composer.hasAttribute("data-thread-context-over")).toBe(true);
    expect(dropThreadContext(inside, refs, true)).toBe(true);
    expect(onDrop).toHaveBeenCalledOnce();
  });

  it("marks the group under the pointer when a tab leaves its window, and lets Escape cancel", async () => {
    const view = window.open("about:blank", "drag-target", "popup,width=800,height=600")!;
    using _view = { [Symbol.dispose]: () => view.close() };
    const popout = { key: "panes:1", window: view, threadRef: null, panes: { id: 1 } };
    useThreadPopoutStore.setState({ popouts: [popout as PanePopout] });
    using _popouts = { [Symbol.dispose]: () => useThreadPopoutStore.setState({ popouts: [] }) };
    using _drag = { [Symbol.dispose]: endThreadContextDrag };
    /** A tab over a group, made by this page as the app makes them, and shown by `doc`. */
    const addGroup = (doc: Document) => {
      const pane = document.createElement("div");
      pane.dataset.chatPane = "1";
      pane.style.cssText = "position:fixed;left:20px;top:20px;width:300px;height:200px";
      const tab = pane.appendChild(document.createElement("button"));
      doc.body.append(pane);
      return { pane, tab, [Symbol.dispose]: () => pane.remove() };
    };
    using main = addGroup(document);
    using other = addGroup(view.document);
    const point = (type: string, at: PointerEventInit) =>
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
        button: type === "pointermove" ? -1 : 0,
        buttons: 1,
        ...at,
      });
    const start = (tab: HTMLElement) => {
      tab.addEventListener(
        "pointerdown",
        (event) =>
          startChatPaneTabDrag(
            event,
            {
              kind: "server",
              threadRef: { environmentId: ENVIRONMENT_ID, threadId: "a" as ThreadId },
            },
            "Thread",
          ),
        { once: true },
      );
      tab.dispatchEvent(point("pointerdown", { clientX: 30, clientY: 30 }));
    };
    const mark = ({ pane }: { pane: HTMLElement }) => pane.dataset.chatPaneDrop;

    // The native frame around the other window's page.
    const side = Math.max(0, (view.outerWidth - view.innerWidth) / 2);
    const top = Math.max(0, view.outerHeight - view.innerHeight - side);
    start(main.tab);
    document.dispatchEvent(
      point("pointermove", {
        clientX: -9000,
        clientY: -9000,
        screenX: Math.round(view.screenX + side + 310),
        screenY: Math.round(view.screenY + top + 120),
      }),
    );
    expect([mark(main), mark(other)]).toEqual([undefined, "right"]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(mark(other)).toBeUndefined();

    // A drag that begins in the other window hears that window's pointer.
    start(other.tab);
    view.document.dispatchEvent(point("pointermove", { clientX: 170, clientY: 215 }));
    expect([mark(main), mark(other)]).toEqual([undefined, "down"]);
    view.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(mark(other)).toBeUndefined();
  });

  it("has room for a new group only where the drop would make one", async () => {
    const chat = (id: string) =>
      ({
        kind: "server",
        threadRef: { environmentId: ENVIRONMENT_ID, threadId: id as ThreadId },
      }) as const;
    useChatPaneStore.setState({
      layout: openChatTab(EMPTY_CHAT_PANE_LAYOUT, chat("a"), "pinned"),
      windows: [],
    });
    using _layouts = {
      [Symbol.dispose]: () =>
        useChatPaneStore.setState({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] }),
    };
    await using screen = await render(
      <div data-chat-pane-grid="" style={{ width: 700, height: 600 }} />,
    );
    const rooms = () =>
      ([undefined, "left", "right", "up", "down"] as const).map((direction) =>
        hasRoomForDrop(chat("b"), { paneId: 1, ...(direction && { direction }) }),
      );
    // Two groups fit above each other here, but not side by side.
    expect(rooms()).toEqual([true, false, false, true, true]);
    screen.container.querySelector<HTMLElement>("[data-chat-pane-grid]")!.style.width = "740px";
    expect(rooms()).toEqual([true, true, true, true, true]);
  });

  it("raises the window that takes a tab or a page, whichever one was used last", () => {
    const chat = (id: string) =>
      ({
        kind: "server",
        threadRef: { environmentId: ENVIRONMENT_ID, threadId: id as ThreadId },
      }) as const;
    const raised: string[] = [];
    const raise = (name: string) => () => {
      raised.push(name);
      return Promise.resolve();
    };
    window.desktopBridge = {
      revealWindow: raise("main"),
      revealThreadPopout: raise("other"),
    } as unknown as NonNullable<typeof window.desktopBridge>;
    using _bridge = { [Symbol.dispose]: () => delete window.desktopBridge };
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, layoutMode: "vscode" });
    using _settings = {
      [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
    };
    // Only what the actions use; no route is a chat, so none is left.
    const router = { state: { matches: [] }, navigate: () => Promise.resolve() };
    installChatPaneNavigation(router as unknown as AnyRouter);
    const main = ["a", "b"].reduce(
      (layout, id) => openChatTab(layout, chat(id), "pinned"),
      EMPTY_CHAT_PANE_LAYOUT,
    );
    const layouts = openPaneWindow({ layout: main, windows: [] }, chat("c"), null);
    useChatPaneStore.setState(layouts);
    using _layouts = {
      [Symbol.dispose]: () =>
        useChatPaneStore.setState({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] }),
    };
    const popout = { key: "panes:1", name: "other", window, threadRef: null, panes: { id: 1 } };
    using _popouts = {
      [Symbol.dispose]: () => useThreadPopoutStore.setState({ popouts: [], workingKey: null }),
    };

    // The app still counts the other window as the one in use, as after a missed focus event.
    useThreadPopoutStore.setState({
      popouts: [popout as unknown as PanePopout],
      workingKey: "panes:1",
    });
    dropChatPaneTab(chat("b"), { paneId: layouts.windows[0]!.layout.focusedPaneId! });
    expect(raised.splice(0)).toEqual(["other"]);
    // A chat in the other window opens a page, which only the main window can show.
    useRightPanelStore.getState().openBrowser(chat("b").threadRef, "page");
    expect(raised.splice(0)).toEqual(["main"]);
    useThreadPopoutStore.setState({ workingKey: null });
    dropChatPaneTab(chat("b"), { paneId: 1 });
    expect(raised.splice(0)).toEqual(["main"]);
  });
});
