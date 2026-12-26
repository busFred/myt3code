import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { DraftId } from "./composerDraftStore";
import {
  activeChatTab,
  canAddChatPane,
  chatPaneGeometry,
  chatPanes,
  chatTabKey,
  closePaneTab,
  closePaneTabs,
  closePaneWindow,
  closeWorkspaceChats,
  closeWorkspaceWindows,
  dropPaneTab,
  EMPTY_CHAT_PANE_LAYOUT,
  findPaneTabWindow,
  focusedChatPane,
  focusChatPane,
  keepPaneTabsUnique,
  lastFocusedChatTab,
  migrateV1ChatPaneLayout,
  migrateV2ChatPaneLayout,
  moveChatTab,
  normalizeChatPaneLayout,
  normalizePaneLayouts,
  openChatTab,
  openPaneTab,
  openPaneWindow,
  openWorkspaceWindows,
  paneWindowOwnerTab,
  paneWindowSpace,
  openSideChatTab,
  pinChatTab,
  placeToolTab,
  reconcilePromotedChatPanes,
  rememberFocusedChat,
  rememberFocusedTools,
  removeChatPane,
  removeChatTab,
  reopenPaneTab,
  replaceChatTab,
  resizeChatPanes,
  rewriteChatThreadRef,
  savedPaneLayouts,
  setWindowPaneLayout,
  splitChatPane,
  toggleExpandedChatPane,
  windowPaneLayout,
  type ChatPaneLayout,
  type PaneLayouts,
  type ToolTab,
} from "./chatPaneLayout.logic";
import { createMemoryStorage } from "./lib/storage";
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
const tool = (surfaceId: string, owner = a): ToolTab => ({
  kind: "tool",
  threadRef: owner.threadRef,
  surfaceId,
});
const file = tool("file:src/a.ts ");
const diff = tool("diff");
const terminal = tool("terminal:1", b);
const tabsOf = (layout: ChatPaneLayout) => chatPanes(layout.root).map((pane) => pane.tabs);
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

  it("decodes groups strictly and rejects broken invariants and legacy values", () => {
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
    expect(migrateV1ChatPaneLayout(legacy)).toEqual(initial);
    expect(
      migrateV1ChatPaneLayout({ ...legacy, panes: [{ ...legacy.panes[0], session: b }] }),
    ).toBe(EMPTY_CHAT_PANE_LAYOUT);
  });

  it("keeps tool tabs and empty groups through a save, and rejects broken ones", () => {
    const withTools = openPaneTab(initial, file, { paneId: 1, mode: "preview" });
    const saved = rememberFocusedChat(splitChatPane(withTools, 1, null, "right", size));
    expect(tabsOf(saved)).toEqual([[a, file], []]);
    expect(normalizeChatPaneLayout(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    const pane = initial.root!;
    for (const root of [
      { ...pane, activeTabKey: null },
      { ...pane, tabs: [] },
      { ...pane, tabs: [a, file, file] },
      { ...pane, tabs: [a, { ...file, surfaceId: "" }] },
      { ...pane, tabs: [a, { ...file, kind: "later" }] },
    ]) {
      expect(normalizeChatPaneLayout({ ...initial, root })).toBe(EMPTY_CHAT_PANE_LAYOUT);
    }
    expect(chatTabKey(tool("b:c", server("a")))).not.toBe(chatTabKey(tool("c", server("a:b"))));
  });

  it("opens, moves and splits tool tabs like chats", () => {
    const opened = openPaneTab(initial, file, { paneId: 1, index: 0, reveal: "none" });
    expect(opened.root).toMatchObject({ tabs: [file, a], activeTabKey: chatTabKey(a) });
    const split = splitChatPane(opened, 1, file, "right", size);
    expect(tabsOf(split)).toEqual([[a], [file]]);
    const revealed = openPaneTab(split, diff, { paneId: 1, reveal: "activate" });
    expect(revealed.focusedPaneId).toBe(split.focusedPaneId);
    expect(chatPanes(revealed.root)[0]?.activeTabKey).toBe(chatTabKey(diff));
    expect(tabsOf(moveChatTab(revealed, file, 1, 1))).toEqual([[a, file, diff]]);
    expect(tabsOf(moveChatTab(opened, file, 1, 2))).toEqual([[a, file]]);
  });

  it("previews a tool without replacing the previewed chat it came from", () => {
    const chat = openChatTab(EMPTY_CHAT_PANE_LAYOUT, a, "preview");
    const previewed = openChatTab(chat, file, "preview");
    expect(previewed.root).toMatchObject({ tabs: [a, file], previewTabKey: chatTabKey(file) });
    expect(tabsOf(openChatTab(previewed, diff, "preview"))).toEqual([[a, diff]]);
  });

  it("focuses, resizes, fills and closes an empty group", () => {
    const split = splitChatPane(initial, 1, null, "right", size);
    const empty = focusedChatPane(split)!;
    expect(activeChatTab(empty)).toBeNull();
    expect(focusChatPane(focusChatPane(split, 1), empty.id)).toEqual(split);
    expect(focusChatPane(split, 99)).toBe(split);
    if (!split.root || !("children" in split.root)) throw new Error("expected a split");
    expect(resizeChatPanes(split, split.root, [0.3, 0.7]).root).toMatchObject({
      sizes: [0.3, 0.7],
    });
    expect(tabsOf(openChatTab(split, b, "preview"))).toEqual([[a], [b]]);
    expect(
      tabsOf(moveChatTab(openChatTab(focusChatPane(split, 1), b, "pinned"), b, empty.id)),
    ).toEqual([[a], [b]]);
    expect(removeChatPane(split, empty.id)).toEqual(initial);
    const alone = removeChatTab(split, 1, chatTabKey(a));
    expect(tabsOf(alone)).toEqual([[]]);
    expect(normalizeChatPaneLayout(alone)).toEqual(alone);
    expect(removeChatPane(alone, empty.id)).toBe(EMPTY_CHAT_PANE_LAYOUT);
  });

  it("replaces a tab in place, or shows the one already open", () => {
    const tabs = [diff, b].reduce<ChatPaneLayout>(
      (layout, tab) => openChatTab(layout, tab, "pinned"),
      openChatTab(initial, tool("files"), "preview"),
    );
    const key = chatTabKey(tool("files"));
    expect(replaceChatTab(tabs, key, file).root).toMatchObject({
      tabs: [a, file, diff, b],
      activeTabKey: chatTabKey(b),
      previewTabKey: chatTabKey(file),
    });
    expect(replaceChatTab(openChatTab(tabs, tool("files"), "route"), key, diff).root).toMatchObject(
      { tabs: [a, diff, b], activeTabKey: chatTabKey(diff), previewTabKey: null },
    );
  });

  it("reopens a closed tab at its index, or its group beside all its old neighbors", () => {
    const tabs = openChatTab(openChatTab(initial, file, "pinned"), b, "pinned");
    const inGroup = closePaneTab(tabs, 1, chatTabKey(file));
    expect(tabsOf(inGroup.layout)).toEqual([[a, b]]);
    expect(tabsOf(reopenPaneTab(inGroup.layout, inGroup.closed!, size))).toEqual([[a, file, b]]);

    const right = splitChatPane(initial, 1, b, "right", size);
    const nested = splitChatPane(right, right.focusedPaneId, c, "down", size);
    if (!nested.root || !("children" in nested.root)) throw new Error("expected a split");
    const resized = resizeChatPanes(nested, nested.root, [0.25, 0.75]);
    const { layout, closed } = closePaneTab(resized, 1, chatTabKey(a));
    expect(reopenPaneTab(layout, closed!, size).root).toEqual(resized.root);
    // Without room for the group, the tab still comes back.
    expect(tabsOf(reopenPaneTab(layout, closed!, { width: 500, height: 600 })).flat()).toContain(a);
    expect(closePaneTab(initial, 1, "missing")).toEqual({ layout: initial, closed: null });
  });

  it("rewrites every tab of one thread", () => {
    const split = splitChatPane(openChatTab(initial, file, "pinned"), 1, diff, "right", size);
    const layout = openChatTab(split, terminal, "pinned");
    expect(tabsOf(rewriteChatThreadRef(layout, a.threadRef, d.threadRef))).toEqual([
      [d, tool(file.surfaceId, d)],
      [tool("diff", d), terminal],
    ]);
  });

  it("places a tool tab by the agreed order", () => {
    const holdsFiles = (tab: ToolTab) => tab.surfaceId.startsWith("file");
    const place = (layout: ChatPaneLayout, options = {}, tab = diff) =>
      placeToolTab(layout, tab, { size, holdsFiles, ...options });
    const right = splitChatPane(initial, 1, b, "right", size);
    const three = splitChatPane(right, 1, file, "down", size);
    const [first, below, beside] = [a, file, b].map(
      (tab) => chatPanes(three.root).find((pane) => pane.tabs.includes(tab))!.id,
    ) as [number, number, number];
    const groupOf = (layout: ChatPaneLayout, tab: ToolTab = diff) =>
      chatPanes(layout.root).find((pane) => pane.tabs.includes(tab))?.id;

    expect(groupOf(place(three, { askedPaneId: beside }, file), file)).toBe(below);
    expect(groupOf(place(three, { askedPaneId: first, fromPaneId: first }))).toBe(first);
    expect(groupOf(place(three, { fromPaneId: first }))).toBe(below);
    expect(groupOf(place(right, { fromPaneId: 1 }))).toBe(right.focusedPaneId);
    expect(tabsOf(place(initial))).toEqual([[a], [diff]]);
    const background = place(initial, { reveal: "none" });
    expect(tabsOf(background)).toEqual([[a], [diff]]);
    expect(background.focusedPaneId).toBe(1);
    expect(tabsOf(place(initial, { size: { width: 700, height: 600 } }))).toEqual([[a, diff]]);
  });

  it("remembers the last chat behind a tool tab and falls back when it closes", () => {
    const split = splitChatPane(openChatTab(initial, d, "pinned"), 1, b, "right", size);
    const onTool = rememberFocusedChat(
      openChatTab(rememberFocusedChat(openChatTab(split, a, "route")), diff, "pinned"),
    );
    expect(lastFocusedChatTab(onTool)).toEqual(a);
    expect(lastFocusedChatTab(rewriteChatThreadRef(onTool, a.threadRef, c.threadRef))).toEqual(c);
    expect(lastFocusedChatTab(removeChatTab(onTool, 1, chatTabKey(a)))).toEqual(b);
    expect(
      lastFocusedChatTab(splitChatPane(EMPTY_CHAT_PANE_LAYOUT, null, null, "right", size)),
    ).toBeNull();
  });

  it("loads the newest saved layout, leaves old entries alone and keeps the drafts it names", async () => {
    const draft = { kind: "draft", draftId: DraftId.make("draft") } as const;
    const { lastChatTabKey: _, ...v2 } = openChatTab(initial, draft, "pinned");
    const v1 = {
      panes: [{ id: 1, tabs: [b], activeTabKey: chatTabKey(b), session: b }],
      sizes: [1],
      focusedPaneId: 1,
      maximized: false,
    };
    const v3 = openChatTab(initial, terminal, "pinned");
    const save = (layout: unknown) => JSON.stringify({ state: { layout }, version: 0 });
    const key = (version: number) => `t3code:chat-panes:v${version}`;
    expect(migrateV2ChatPaneLayout(v2)).toEqual({ ...v2, lastChatTabKey: null });

    const storage = createMemoryStorage();
    storage.setItem(key(3), save(openChatTab(v3, draft, "pinned")));
    vi.stubGlobal("window", { localStorage: storage });
    try {
      vi.resetModules();
      const { isDraftInPanes } = await import("./paneDrafts");
      const ownedDrafts = () =>
        [
          { id: "draft", threadRef: d.threadRef },
          { id: "b", threadRef: b.threadRef },
          { id: "c", threadRef: c.threadRef },
        ]
          .filter(({ id, threadRef }) => isDraftInPanes(id, threadRef))
          .map(({ id }) => id);
      // Drafts can be saved before the pane store loads.
      expect(ownedDrafts()).toEqual(["draft", "b"]);

      const { useChatPaneStore } = await import("./chatPaneStore");
      const windowed = openPaneWindow(
        { layout: openChatTab(v3, draft, "pinned"), windows: [] },
        draft,
        { x: 10, y: 20, width: 900, height: 700 },
      );
      const [{ layout: windowLayout, bounds }] = windowed.windows as [
        PaneLayouts["windows"][number],
      ];
      const saveWindows = (windows: unknown) =>
        JSON.stringify({ state: { layout: windowed.layout, windows }, version: 0 });
      const cases: {
        saved: Record<number, string>;
        tabs: unknown;
        windows?: unknown;
        owned: string[];
      }[] = [
        { saved: { 1: save(v1) }, tabs: [[b]], owned: [] },
        { saved: { 1: save(v1), 2: save(v2) }, tabs: [[a, draft]], owned: ["draft"] },
        {
          saved: { 1: save(v1), 2: save(v2), 3: save(v3) },
          tabs: [[a, terminal]],
          owned: ["b"],
        },
        {
          saved: { 3: saveWindows(windowed.windows) },
          tabs: [[a, terminal]],
          windows: [{ tabs: [[draft]], bounds }],
          owned: ["draft", "b"],
        },
        // A broken window is dropped alone, and a tab the main window has stays there.
        {
          saved: {
            3: saveWindows([
              null,
              { bounds },
              { layout: { root: "broken" } },
              { layout: openChatTab(windowLayout, a, "pinned"), bounds: "broken" },
            ]),
          },
          tabs: [[a, terminal]],
          windows: [{ tabs: [[draft]], bounds: null }],
          owned: ["draft", "b"],
        },
        { saved: { 2: "{broken" }, tabs: [], owned: [] },
        { saved: { 2: save(v2), 3: "{broken" }, tabs: [], owned: [] },
      ];
      for (const { saved, tabs, windows = [], owned } of cases) {
        useChatPaneStore.setState({ layout: EMPTY_CHAT_PANE_LAYOUT, windows: [] });
        for (const version of [1, 2, 3]) {
          const value = saved[version];
          if (value === undefined) await storage.removeItem(key(version));
          else await storage.setItem(key(version), value);
        }
        await useChatPaneStore.persist.rehydrate();
        const loaded = useChatPaneStore.getState();
        expect(tabsOf(loaded.layout)).toEqual(tabs);
        expect(
          loaded.windows.map((entry) => ({ tabs: tabsOf(entry.layout), bounds: entry.bounds })),
        ).toEqual(windows);
        expect(ownedDrafts()).toEqual(owned);
        for (const version of [1, 2]) {
          expect(storage.getItem(key(version))).toBe(saved[version] ?? null);
        }
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** Each window's groups, the main one first, as the ids of their tabs. */
  const show = ({ layout, windows }: PaneLayouts) =>
    [layout, ...windows.map((entry) => entry.layout)].map((entry) =>
      tabsOf(entry).map((tabs) =>
        tabs.map((tab) =>
          tab.kind === "tool"
            ? tab.surfaceId
            : tab.kind === "server"
              ? tab.threadRef.threadId
              : tab.draftId,
        ),
      ),
    );
  const tabbed = [b, diff, d].reduce((layout, tab) => openChatTab(layout, tab, "pinned"), initial);
  const mainOnly: PaneLayouts = { layout: tabbed, windows: [] };

  it("moves tabs between windows, each tab staying in one of them", () => {
    const opened = openPaneWindow(mainOnly, b, { x: 5, y: 6 });
    expect(show(opened)).toEqual([[["a", "diff", "d"]], [["b"]]]);
    const [{ id, layout, bounds }] = opened.windows as [PaneLayouts["windows"][number]];
    expect(bounds).toEqual({ x: 5, y: 6 });
    const paneId = layout.focusedPaneId!;

    const inserted = dropPaneTab(opened, diff, { paneId, index: 0 }, size);
    expect(show(inserted)).toEqual([[["a", "d"]], [["diff", "b"]]]);
    const split = dropPaneTab(inserted, d, { paneId, direction: "right" }, size);
    expect(show(split)).toEqual([[["a"]], [["diff", "b"], ["d"]]]);
    // Without room for another group nothing moves.
    const small = { width: 500, height: 400 };
    expect(dropPaneTab(inserted, d, { paneId, direction: "right" }, small)).toBe(inserted);
    // The main window may lose its last tab, and a window that does closes.
    const emptied = dropPaneTab(split, a, { paneId }, size);
    expect(show(emptied)).toEqual([[[]], [["diff", "b", "a"], ["d"]]]);
    expect(show(closePaneTabs(emptied, [diff, b, a, d]))).toEqual([[[]]]);
    expect(show(dropPaneTab(opened, b, { paneId: 1, index: 1 }, size))).toEqual([
      [["a", "b", "diff", "d"]],
    ]);

    const second = openPaneWindow(split, b, null);
    expect(show(second)).toEqual([[["a"]], [["diff"], ["d"]], [["b"]]]);
    // Closing a window returns its tabs to the focused group, which shows its focused one.
    const closed = closePaneWindow(second, id);
    expect(show(closed)).toEqual([[["a", "diff", "d"]], [["b"]]]);
    expect(activeChatTab(focusedChatPane(closed.layout)!)).toEqual(d);
  });

  it("keeps a sent draft's thread in the window that had it open already", () => {
    const draft = { kind: "draft", draftId: DraftId.make("draft") } as const;
    const withDraft = openChatTab(openChatTab(initial, b, "pinned"), draft, "pinned");
    const before = openPaneWindow({ layout: withDraft, windows: [] }, draft, null);
    const sent = {
      ...before,
      windows: before.windows.map((entry) => ({
        ...entry,
        layout: replaceChatTab(entry.layout, chatTabKey(draft), b),
      })),
    };
    expect(show(sent)).toEqual([[["a", "b"]], [["b"]]]);
    expect(show(keepPaneTabsUnique(sent, before))).toEqual([[["a", "b"]]]);
  });

  it("opens a chat once in the main window's space and once in each workspace", () => {
    const opened = openWorkspaceWindows(mainOnly, "w1");
    const [home] = opened.windows as [PaneLayouts["windows"][number]];
    expect(show(opened)).toEqual([[["a", "b", "diff", "d"]], [[]]]);
    const inHome = (layouts: PaneLayouts, tab: ThreadRouteTarget) =>
      setWindowPaneLayout(
        layouts,
        home.id,
        openChatTab(windowPaneLayout(layouts, home.id), tab, "pinned"),
      );
    const both = keepPaneTabsUnique(inHome(inHome(opened, a), b), opened);
    expect(show(both)).toEqual([[["a", "b", "diff", "d"]], [["a", "b"]]]);
    expect(findPaneTabWindow(both, a, home.id)).toBe(home.id);
    expect(findPaneTabWindow(both, a, 0)).toBe(0);
    expect(findPaneTabWindow(both, d, home.id)).toBeUndefined();
    // A tool is in one window at all.
    expect(findPaneTabWindow(both, diff, home.id)).toBe(0);

    // Dragged out of the workspace, it leaves only that one, and the new window belongs to it.
    const out = openPaneWindow(both, a, null, home.id);
    expect(show(out)).toEqual([[["a", "b", "diff", "d"]], [["b"]], [["a"]]]);
    expect(paneWindowSpace(out, 2)).toBe("w1");
    expect(show(closePaneWindow(out, 2))).toEqual([[["a", "b", "diff", "d"]], [["b", "a"]]]);
    // Dragged from the main window into the workspace, it leaves the main one.
    const paneId = focusedChatPane(windowPaneLayout(both, home.id))!.id;
    expect(show(dropPaneTab(both, a, { paneId }, size, 0))).toEqual([
      [["b", "diff", "d"]],
      [["a", "b"]],
    ]);
    // The workspace's own window stays without a tab; a thread that is gone leaves every window.
    expect(show(closePaneTabs(both, [a, b]))).toEqual([[["diff", "d"]], [[]]]);
  });

  it("brings a workspace back as it closed, and older versions read only the other windows", () => {
    const detached = openPaneWindow(mainOnly, d, null);
    const opened = openWorkspaceWindows(detached, "w1");
    const homeId = opened.windows[1]!.id;
    const filled = setWindowPaneLayout(
      opened,
      homeId,
      openChatTab(openChatTab(windowPaneLayout(opened, homeId), a, "pinned"), b, "pinned"),
    );
    const out = openPaneWindow(filled, b, { x: 1, y: 2 }, homeId);
    const closed = closeWorkspaceWindows(out, "w1");
    expect(show(closed)).toEqual([[["a", "b", "diff"]], [["d"]]]);
    const reload = (layouts: PaneLayouts) =>
      normalizePaneLayouts(JSON.parse(JSON.stringify(savedPaneLayouts(layouts))));
    const again = openWorkspaceWindows(reload(closed), "w1");
    expect(show(again)).toEqual([[["a", "b", "diff"]], [["d"]], [["a"]], [["b"]]]);
    expect(again.windows.at(-1)).toMatchObject({ workspaceId: "w1", bounds: { x: 1, y: 2 } });
    expect(show(reload(again))).toEqual(show(again));

    expect(savedPaneLayouts(out).windows).toHaveLength(1);
    expect(savedPaneLayouts(detached)).toEqual({
      layout: detached.layout,
      windows: detached.windows,
    });
    // A thread hidden in the workspace leaves only that one, also while its window is closed.
    const hidden = new Set([chatTabKey(a)]);
    expect(show(closeWorkspaceChats(out, "w1", hidden))).toEqual([
      [["a", "b", "diff"]],
      [["d"]],
      [[]],
      [["b"]],
    ]);
    expect(show(openWorkspaceWindows(closeWorkspaceChats(closed, "w1", hidden), "w1"))).toEqual([
      [["a", "b", "diff"]],
      [["d"]],
      [[]],
      [["b"]],
    ]);
    const forgotten = closeWorkspaceWindows(closed, "w1", true);
    expect(show(openWorkspaceWindows(forgotten, "w1")).at(-1)).toEqual([[]]);
  });

  it("lets a window of tools work for the thread of the tool used last, else the main chat", () => {
    const withTools = openChatTab(openChatTab(initial, file, "pinned"), terminal, "pinned");
    const opened = openPaneWindow({ layout: withTools, windows: [] }, file, null);
    const id = opened.windows[0]!.id;
    const paneId = opened.windows[0]!.layout.focusedPaneId!;
    const both = rememberFocusedTools(dropPaneTab(opened, terminal, { paneId }, size));
    const emptied = rememberFocusedTools({
      ...both,
      windows: both.windows.map((entry) => ({
        ...entry,
        layout: splitChatPane(entry.layout, paneId, null, "right", size),
      })),
    });
    expect(paneWindowOwnerTab(emptied, id)).toEqual(terminal);
    expect(paneWindowOwnerTab(closePaneTabs(emptied, [terminal]), id)).toEqual(file);
    expect(paneWindowOwnerTab(closePaneTabs(emptied, [terminal, file]), id)).toEqual(a);
  });

  it("gives a double-clicked group the most room, then shares the room evenly", () => {
    const beside = splitChatPane(initial, 1, b, "right", size);
    const layout = splitChatPane(beside, beside.focusedPaneId, c, "down", size);
    const [, top, bottom] = chatPanes(layout.root);
    const rects = (next: ChatPaneLayout) =>
      new Map(
        chatPaneGeometry(next.root!, size).groups.map(({ pane, rect }) => [
          pane.id,
          [Math.round(rect.width), Math.round(rect.height)],
        ]),
      );
    const expanded = toggleExpandedChatPane(layout, bottom!.id, size);
    expect(rects(expanded).get(bottom!.id)).toEqual([1639, 959]);
    expect(rects(expanded).get(top!.id)).toEqual([1639, 240]);
    expect(rects(toggleExpandedChatPane(expanded, top!.id, size)).get(top!.id)).toEqual([
      1639, 959,
    ]);
    const even = toggleExpandedChatPane(expanded, bottom!.id, size);
    expect(rects(even).get(1)).toEqual([1000, 1200]);
    expect(toggleExpandedChatPane(initial, 1, size)).toBe(initial);
  });
});
