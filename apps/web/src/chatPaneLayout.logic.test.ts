import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { DraftId } from "./composerDraftStore";
import {
  activeChatTab,
  addChatPane,
  chatTabKey,
  EMPTY_CHAT_PANE_LAYOUT,
  normalizeChatPaneLayout,
  reconcilePromotedChatPanes,
  removeChatPane,
  removeChatTab,
  resizeChatPanes,
  syncChatPaneRoute,
} from "./chatPaneLayout.logic";
import type { ThreadRouteTarget } from "./threadRoutes";

const server = (
  id: string,
  environment = "first",
): Extract<ThreadRouteTarget, { kind: "server" }> => ({
  kind: "server",
  threadRef: { environmentId: EnvironmentId.make(environment), threadId: ThreadId.make(id) },
});

describe("chat pane layout", () => {
  it("routes a child into its existing session pane, preserving other panes and deduplicating tabs", () => {
    const root = server("root");
    const child = server("child");
    const other = server("root", "second");
    const initial = syncChatPaneRoute(EMPTY_CHAT_PANE_LAYOUT, root, root);
    const split = syncChatPaneRoute(addChatPane(initial, other, other), other, other);
    const opened = syncChatPaneRoute(split, child, root);
    expect(opened.panes[0]?.tabs).toEqual([root, child]);
    expect(opened.panes[1]).toBe(split.panes[1]);
    expect(opened.focusedPaneId).toBe(initial.focusedPaneId);
    expect(syncChatPaneRoute(opened, child, root)).toBe(opened);
    expect(syncChatPaneRoute(opened, child, child)).toBe(opened);
    const rootActive = syncChatPaneRoute(opened, root, root);
    const unfocused = syncChatPaneRoute(rootActive, other, other);
    const childAsSession = syncChatPaneRoute(unfocused, child, child);
    expect(childAsSession.panes[0]?.tabs).toEqual([root, child]);
    expect(activeChatTab(childAsSession.panes[0]!)).toEqual(child);
    expect(childAsSession.focusedPaneId).toBe(initial.focusedPaneId);
    expect(syncChatPaneRoute(childAsSession, child, child)).toBe(childAsSession);
    const switched = syncChatPaneRoute(opened, other, other);
    expect(switched.panes[0]).toBe(opened.panes[0]);
    const replacement = server("new");
    expect(syncChatPaneRoute(switched, replacement, replacement).panes).toEqual([
      switched.panes[0],
      {
        ...switched.panes[1],
        session: replacement,
        tabs: [replacement],
        activeTabKey: chatTabKey(replacement),
      },
    ]);
  });

  it("retains the pane through draft promotion and keeps the root when a child tab closes", () => {
    const draftId = DraftId.make("draft");
    const draft = { kind: "draft", draftId } as const;
    const root = server("root");
    const child = server("child");
    const initial = syncChatPaneRoute(EMPTY_CHAT_PANE_LAYOUT, draft, draft);
    const promoted = reconcilePromotedChatPanes(initial, () => root.threadRef);
    const pane = promoted.panes[0]!;
    expect(pane.id).toBe(initial.panes[0]?.id);
    expect(promoted.sizes).toBe(initial.sizes);
    expect(pane.tabs).toEqual([root]);
    const opened = syncChatPaneRoute(promoted, child, root);
    expect(removeChatTab(opened, pane.id, chatTabKey(root))).toBe(opened);
    const closed = removeChatTab(opened, pane.id, chatTabKey(child));
    expect(activeChatTab(closed.panes[0]!)).toEqual(root);
  });

  it("reconciles an unfocused draft before its server thread can open in a second pane", () => {
    const front = server("front");
    const promoted = server("promoted");
    const draft = { kind: "draft", draftId: DraftId.make("draft") } as const;
    const layout = addChatPane(addChatPane(EMPTY_CHAT_PANE_LAYOUT, front, front), draft, draft);
    const resolve = () => promoted.threadRef;
    const reconciled = reconcilePromotedChatPanes(layout, resolve);
    expect(reconciled.panes[1]).toMatchObject({
      id: layout.panes[1]?.id,
      session: promoted,
      tabs: [promoted],
      activeTabKey: chatTabKey(promoted),
    });
    expect(reconciled.focusedPaneId).toBe(layout.focusedPaneId);
    expect(addChatPane(reconciled, promoted, promoted)).toBe(reconciled);
    expect(reconcilePromotedChatPanes(reconciled, resolve)).toBe(reconciled);
    const duplicate = addChatPane(layout, promoted, promoted);
    expect(reconcilePromotedChatPanes(duplicate, resolve).panes).toEqual([
      duplicate.panes[0],
      duplicate.panes[2],
    ]);
    const frontAndPromoted = syncChatPaneRoute(EMPTY_CHAT_PANE_LAYOUT, promoted, front);
    const duplicateTab = syncChatPaneRoute(frontAndPromoted, draft, front);
    expect(reconcilePromotedChatPanes(duplicateTab, resolve).panes).toEqual(frontAndPromoted.panes);
  });

  it("falls back to an empty layout when persisted state breaks the pane invariants", () => {
    const a = server("a");
    const b = server("b");
    const layout = addChatPane(addChatPane(EMPTY_CHAT_PANE_LAYOUT, a, a), b, b);
    const [first, second] = layout.panes;
    expect(normalizeChatPaneLayout(layout)).toEqual(layout);
    for (const invalid of [
      {},
      { ...layout, focusedPaneId: 99 },
      { ...layout, sizes: [1] },
      { ...layout, sizes: [0, 1] },
      { ...layout, sizes: [Infinity, 1] },
      { ...layout, sizes: [0.6, 0.6] },
      { ...layout, panes: [first, { ...second, id: first?.id }] },
      { ...layout, panes: [first, { ...first, id: second?.id }] },
      { ...layout, panes: [first, { ...second, tabs: [{ kind: "server", threadRef: {} }] }] },
    ]) {
      expect(normalizeChatPaneLayout(invalid)).toBe(EMPTY_CHAT_PANE_LAYOUT);
    }
  });

  it("reconciles a previously unlisted child once its ancestry arrives", () => {
    const child = server("child");
    const root = server("root");
    const layout = addChatPane(syncChatPaneRoute(EMPTY_CHAT_PANE_LAYOUT, child, null), root, root);
    const resolved = syncChatPaneRoute(layout, child, root);
    expect(resolved.panes).toEqual([
      { ...layout.panes[1], tabs: [root, child], activeTabKey: chatTabKey(child) },
    ]);
    expect(resolved.sizes).toEqual([1]);
  });

  it("caps the split count and keeps widths normalized after resizing and closing", () => {
    const panes = [server("a"), server("b"), server("c"), server("d")];
    const layout = panes.reduce(
      (state, target) => addChatPane(state, target, target),
      EMPTY_CHAT_PANE_LAYOUT,
    );
    expect(addChatPane(layout, server("e"), server("e"))).toBe(layout);
    expect(addChatPane(layout, panes[0]!, panes[0]!)).toBe(layout);
    const sizes = resizeChatPanes(layout.sizes, 0, 1);
    expect(sizes[0]).toBeCloseTo(0.4);
    expect(sizes[1]).toBeCloseTo(0.1);
    const closed = removeChatPane({ ...layout, sizes }, layout.panes[0]!.id);
    expect(closed.focusedPaneId).toBe(layout.panes[1]!.id);
    expect(closed.sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1);
  });
});
