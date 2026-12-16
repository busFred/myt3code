import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { DraftId } from "./composerDraftStore";
import {
  activeChatTab,
  canAddChatPane,
  chatPaneGeometry,
  chatPanes,
  chatTabKey,
  EMPTY_CHAT_PANE_LAYOUT,
  focusedChatPane,
  migrateChatPaneLayout,
  moveChatTab,
  normalizeChatPaneLayout,
  openChatTab,
  openSideChatTab,
  pinChatTab,
  reconcilePromotedChatPanes,
  removeChatTab,
  splitChatPane,
} from "./chatPaneLayout.logic";
import type { ThreadRouteTarget } from "./threadRoutes";

const server = (
  id: string,
  environment = "first",
): Extract<ThreadRouteTarget, { kind: "server" }> => ({
  kind: "server",
  threadRef: { environmentId: EnvironmentId.make(environment), threadId: ThreadId.make(id) },
});
const a = server("a");
const b = server("b");
const c = server("c", "second");
const d = server("d");
const size = { width: 2000, height: 1200 };
const initial = openChatTab(EMPTY_CHAT_PANE_LAYOUT, a, "pinned");

describe("chat pane layout", () => {
  it("replaces the preview in place and keeps a pinned tab across previews", () => {
    const preview = openChatTab(initial, b, "preview");
    const appended = openChatTab(preview, d, "pinned");
    const replaced = openChatTab(appended, c, "preview");
    expect(focusedChatPane(replaced)).toMatchObject({
      tabs: [a, c, d],
      activeTabKey: chatTabKey(c),
      previewTabKey: chatTabKey(c),
    });
    const pinned = pinChatTab(replaced, c);
    expect(focusedChatPane(pinned)?.previewTabKey).toBeNull();
    expect(focusedChatPane(openChatTab(pinned, b, "preview"))?.tabs).toEqual([a, c, d, b]);
  });

  it("focuses an already open chat across groups without duplicating or unpinning it", () => {
    const split = splitChatPane(initial, initial.focusedPaneId, b, "right", size);
    const opened = openChatTab(split, a, "preview");
    expect(opened.focusedPaneId).toBe(initial.focusedPaneId);
    expect(focusedChatPane(opened)).toEqual(initial.root);
    expect(chatPanes(opened.root).flatMap((pane) => pane.tabs)).toEqual([a, b]);
    expect(openChatTab(opened, a, "route")).toBe(opened);
    const preview = openChatTab(opened, c, "preview");
    expect(focusedChatPane(openChatTab(preview, c, "pinned"))?.previewTabKey).toBeNull();
  });

  it("reuses the pane right of a side chat’s parent even when another group has focus", () => {
    const split = openSideChatTab(initial, a, b, size, "route");
    const below = splitChatPane(split, initial.focusedPaneId, c, "down", size);
    const next = openSideChatTab(below, a, d, size, "preview");
    expect(focusedChatPane(next)?.tabs).toEqual([b, d]);
    expect(chatPanes(next.root)).toHaveLength(3);
    const e = server("e");
    expect(focusedChatPane(openSideChatTab(next, a, e, size, "preview"))).toMatchObject({
      tabs: [b, e],
      previewTabKey: chatTabKey(e),
    });
    expect(focusedChatPane(openSideChatTab(initial, a, b, size, "preview"))?.previewTabKey).toBe(
      chatTabKey(b),
    );
    expect(openSideChatTab(initial, a, b, { ...size, width: 600 }, "route")).toEqual(
      openChatTab(initial, b, "route"),
    );
  });

  it.each([
    ["left", "horizontal", [b, a]],
    ["right", "horizontal", [a, b]],
    ["up", "vertical", [b, a]],
    ["down", "vertical", [a, b]],
  ] as const)(
    "splits %s in reading order and collapses when the last tab closes",
    (direction, axis, order) => {
      const split = splitChatPane(initial, initial.focusedPaneId, b, direction, size);
      expect(split.root).toMatchObject({ direction: axis, sizes: [0.5, 0.5] });
      expect(
        chatPaneGeometry(split.root!, size).groups.map(({ pane }) => activeChatTab(pane)),
      ).toEqual(order);
      const closed = removeChatTab(split, split.focusedPaneId!, chatTabKey(b));
      expect(closed).toEqual(initial);
      expect(removeChatTab(closed, closed.focusedPaneId!, chatTabKey(a))).toBe(
        EMPTY_CHAT_PANE_LAYOUT,
      );
    },
  );

  it("enforces group minimum dimensions and the four-group limit", () => {
    expect(
      canAddChatPane(initial, initial.focusedPaneId, "right", { width: 720, height: 240 }),
    ).toBe(false);
    expect(
      canAddChatPane(initial, initial.focusedPaneId, "right", { width: 721, height: 240 }),
    ).toBe(true);
    expect(
      canAddChatPane(initial, initial.focusedPaneId, "down", { width: 360, height: 480 }),
    ).toBe(false);
    expect(
      canAddChatPane(initial, initial.focusedPaneId, "down", { width: 360, height: 481 }),
    ).toBe(true);
    const split = splitChatPane(initial, initial.focusedPaneId, b, "right", size);
    const third = splitChatPane(split, split.focusedPaneId, c, "down", size);
    const fourth = splitChatPane(third, third.focusedPaneId, d, "left", size);
    expect(chatPanes(fourth.root)).toHaveLength(4);
    expect(splitChatPane(fourth, fourth.focusedPaneId, server("e"), "up", size)).toBe(fourth);
  });

  it("moves a preview into another group as a normal tab and inserts it at the drop slot", () => {
    const split = splitChatPane(
      openChatTab(EMPTY_CHAT_PANE_LAYOUT, a, "preview"),
      1,
      b,
      "right",
      size,
    );
    const moved = moveChatTab(split, a, split.focusedPaneId!, 0);
    expect(chatPanes(moved.root)).toEqual([
      {
        id: split.focusedPaneId,
        tabs: [a, b],
        activeTabKey: chatTabKey(a),
        previewTabKey: null,
      },
    ]);
  });

  it("retains a draft's group through promotion and deduplicates it against an open server tab", () => {
    const draft = { kind: "draft", draftId: DraftId.make("draft") } as const;
    const split = splitChatPane(initial, initial.focusedPaneId, draft, "right", size);
    const promoted = reconcilePromotedChatPanes(split, () => b.threadRef);
    expect(focusedChatPane(promoted)).toMatchObject({ id: split.focusedPaneId, tabs: [b] });
    expect(reconcilePromotedChatPanes(split, () => a.threadRef)).toEqual(initial);
  });

  it("decodes groups strictly and rejects broken invariants and legacy values in v2", () => {
    const split = splitChatPane(initial, initial.focusedPaneId, b, "right", size);
    const [first, second] = chatPanes(split.root);
    expect(normalizeChatPaneLayout(split)).toEqual(split);
    for (const invalid of [
      undefined,
      {},
      { ...split, focusedPaneId: 99 },
      { ...split, root: { ...split.root, sizes: [0.6, 0.6] } },
      { ...split, root: { ...split.root, sizes: [0, 1] } },
      { ...split, root: { ...split.root, children: [first, { ...second, id: first!.id }] } },
      { ...split, root: { ...split.root, children: [first, { ...first, id: second!.id }] } },
      { ...initial, root: { ...initial.root, previewTabKey: "missing" } },
      { ...initial, root: { ...initial.root, tabs: [{ kind: "server", threadRef: {} }] } },
      { ...initial, root: { ...initial.root, id: 0 } },
      { ...initial, root: { ...initial.root, session: a } },
      { panes: [{ ...first, session: a }], sizes: [1], focusedPaneId: 1, maximized: false },
    ]) {
      expect(normalizeChatPaneLayout(invalid)).toBe(EMPTY_CHAT_PANE_LAYOUT);
    }
  });

  it("migrates valid legacy layouts and discards malformed legacy storage", () => {
    const legacy = {
      panes: [{ id: 1, tabs: [a], activeTabKey: chatTabKey(a), session: a }],
      sizes: [1],
      focusedPaneId: 1,
      maximized: false,
    };
    expect(migrateChatPaneLayout(legacy)).toEqual(initial);
    expect(migrateChatPaneLayout({ ...legacy, panes: [{ ...legacy.panes[0], session: b }] })).toBe(
      EMPTY_CHAT_PANE_LAYOUT,
    );
  });
});
