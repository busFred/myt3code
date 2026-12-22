import { memo, useRef } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createPortal } from "react-dom";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { AnyRouter } from "@tanstack/react-router";
import { act, render } from "../../../test/render";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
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
    const edge = { x: rect.left + rect.width / 2, y: rect.bottom - 22 };
    const inside = { ...edge, y: rect.bottom - 26 };
    const label = { title: "Thread", count: 1 };

    moveThreadContextDrag(edge, label, true);
    expect(pane.getAttribute("data-chat-pane-drop")).toBe("down");
    expect(dropThreadContext(edge, refs, true)).toBe(true);
    expect(onDrop).not.toHaveBeenCalled();

    moveThreadContextDrag(inside, label, true);
    expect(pane.hasAttribute("data-chat-pane-drop")).toBe(false);
    expect(composer.hasAttribute("data-thread-context-over")).toBe(true);
    expect(dropThreadContext(inside, refs, true)).toBe(true);
    expect(onDrop).toHaveBeenCalledOnce();
  });
});
