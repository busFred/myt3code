import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  chatPanes,
  type ChatPaneLayout,
  chatTabKey,
  EMPTY_CHAT_PANE_LAYOUT,
  openChatTab,
  openPaneTab,
  openPaneWindow,
  type PaneLayouts,
  splitChatPane,
  type ToolTab,
} from "./chatPaneLayout.logic";
import type { RightPanelSurface, ThreadRightPanelState } from "./rightPanelStore";
import {
  followPanelChange,
  followPanelChangeInWindows,
  type PanelChange,
  panelOnScreen,
  placeSavedPanel,
} from "./toolTabBridge";

const threadRef = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("a"));
const chatA = { kind: "server", threadRef } as const;
const chatB = {
  kind: "server",
  threadRef: scopeThreadRef(threadRef.environmentId, ThreadId.make("b")),
} as const;
const size = { width: 1600, height: 1000 };
const tool = (surfaceId: string): ToolTab => ({ kind: "tool", threadRef, surfaceId });

const surfaces = {
  files: { id: "files", kind: "files" },
  diff: { id: "diff", kind: "diff" },
  "browser:new": { id: "browser:new", kind: "preview", resourceId: null },
  "browser:1": { id: "browser:1", kind: "preview", resourceId: "1" },
  "file:a.ts": {
    id: "file:a.ts",
    kind: "file",
    relativePath: "a.ts",
    revealLine: null,
    revealRequestId: 1,
  },
  "file:p.ts": {
    id: "file:p.ts",
    kind: "file",
    relativePath: "p.ts",
    revealLine: null,
    revealRequestId: 1,
    tabMode: "preview",
  },
  "terminal:t": {
    id: "terminal:t",
    kind: "terminal",
    resourceId: "t",
    terminalIds: ["t"],
    activeTerminalId: "t",
  },
} satisfies Record<string, RightPanelSurface>;
type SurfaceId = keyof typeof surfaces;

const panel = (ids: SurfaceId[], active: SurfaceId | null, isOpen = active !== null) =>
  ({
    isOpen,
    activeSurfaceId: active,
    surfaces: ids.map((id) => surfaces[id]),
  }) as ThreadRightPanelState;

/** The groups as `id: tabs`, the shown tab in brackets and the focused group marked `*`. */
const show = (layout: ChatPaneLayout) =>
  chatPanes(layout.root).map((pane) => {
    const tabs = pane.tabs.map((tab) => {
      const name =
        tab.kind === "tool" ? tab.surfaceId : tab.kind === "server" ? tab.threadRef.threadId : "";
      const preview = chatTabKey(tab) === pane.previewTabKey ? "~" : "";
      return chatTabKey(tab) === pane.activeTabKey ? `[${preview}${name}]` : `${preview}${name}`;
    });
    return `${pane.id}${pane.id === layout.focusedPaneId ? "*" : ""}: ${tabs.join(" ")}`;
  });

const oneChat = openChatTab(EMPTY_CHAT_PANE_LAYOUT, chatA, "pinned");
/** Chat A focused, with `ids` in a second group beside it. */
const beside = (...ids: string[]) => {
  const split = splitChatPane(oneChat, 1, tool(ids[0]!), "right", size);
  const all = ids
    .slice(1)
    .reduce((next, id) => openPaneTab(next, tool(id), { paneId: 2, reveal: "activate" }), split);
  return openChatTab(all, chatA, "route");
};
const focused = (layout: ChatPaneLayout, id: string) => openChatTab(layout, tool(id), "route");

const follow = (
  layout: ChatPaneLayout,
  change: Partial<PanelChange> & Pick<PanelChange, "before" | "after">,
  context: { askedPaneId?: number; typing?: boolean; unseen?: () => boolean } = {},
) =>
  followPanelChange(
    layout,
    { threadRef, byUser: true, closing: false, ...change },
    {
      size,
      askedPaneId: null,
      typing: false,
      unseen: () => false,
      ownerChatKeys: new Set([chatTabKey(chatA)]),
      holdsFiles: (tab) => tab.surfaceId.startsWith("file"),
      ...context,
    },
  );

describe("followPanelChange", () => {
  const none = panel([], null);
  it.each([
    [
      "a user's new tool splits right of the chat and takes the focus",
      oneChat,
      none,
      panel(["files"], "files"),
      true,
      ["1: [a]", "2*: [files]"],
    ],
    [
      "a user's tool joins the neighbor",
      beside("diff"),
      panel(["diff"], "diff"),
      panel(["diff", "terminal:t"], "terminal:t"),
      true,
      ["1: [a]", "2*: diff [terminal:t]"],
    ],
    [
      "a tool opened from a tool of its thread stays in that group",
      focused(beside("file:a.ts"), "file:a.ts"),
      panel(["file:a.ts"], "file:a.ts"),
      panel(["file:a.ts", "diff"], "diff"),
      true,
      ["1: [a]", "2*: file:a.ts [diff]"],
    ],
    [
      "picking a file replaces the Files tab in place",
      beside("files", "diff"),
      panel(["files", "diff"], "files"),
      panel(["diff", "file:a.ts"], "file:a.ts"),
      true,
      ["1: [a]", "2*: [file:a.ts] diff"],
    ],
    [
      "a new browser tab becomes its real page in place",
      beside("browser:new", "diff"),
      panel(["browser:new", "diff"], "browser:new"),
      panel(["diff", "browser:1"], "browser:1"),
      true,
      ["1: [a]", "2*: [browser:1] diff"],
    ],
    [
      "a previewed file opens as a preview tab",
      beside("diff"),
      panel(["diff"], "diff"),
      panel(["diff", "file:p.ts"], "file:p.ts"),
      true,
      ["1: [a]", "2*: diff [~file:p.ts]"],
    ],
    [
      "hiding the panel puts its tab away",
      beside("diff", "browser:1"),
      panel(["diff", "browser:1"], "browser:1"),
      panel(["diff", "browser:1"], "browser:1", false),
      true,
      ["1*: [a]", "2: [diff]"],
    ],
    [
      "renaming another tool moves nothing",
      beside("diff", "terminal:t"),
      panel(["diff", "terminal:t"], "diff"),
      { ...panel(["diff"], "diff"), surfaces: [surfaces.diff, { ...surfaces["terminal:t"] }] },
      true,
      ["1*: [a]", "2: diff [terminal:t]"],
    ],
    [
      "an agent's new tool shows without taking the focus",
      oneChat,
      none,
      panel(["diff"], "diff"),
      false,
      ["1*: [a]", "2: [diff]"],
    ],
    [
      "a tool a sync adds waits behind the shown one",
      beside("diff"),
      panel(["diff"], "diff"),
      panel(["diff", "browser:1"], "diff"),
      false,
      ["1*: [a]", "2: [diff] browser:1"],
    ],
    [
      "a tool a sync adds never splits the grid",
      oneChat,
      none,
      panel(["browser:1"], "browser:1", false),
      false,
      ["1*: [a] browser:1"],
    ],
    [
      "an agent's reveal switches the other group's tab",
      beside("browser:1", "diff"),
      panel(["browser:1", "diff"], "diff"),
      panel(["browser:1", "diff"], "browser:1"),
      false,
      ["1*: [a]", "2: [browser:1] diff"],
    ],
    [
      "the store's fallback after a page closed is no reveal",
      beside("diff", "terminal:t", "browser:1"),
      panel(["diff", "terminal:t", "browser:1"], "browser:1"),
      panel(["diff", "terminal:t"], "diff"),
      false,
      ["1*: [a]", "2: diff [terminal:t]"],
    ],
  ] satisfies Array<
    [string, ChatPaneLayout, ThreadRightPanelState, ThreadRightPanelState, boolean, string[]]
  >)("%s", (_name, layout, before, after, byUser, expected) => {
    expect(show(follow(layout, { before, after, byUser }).layout)).toEqual(expected);
  });

  it("leaves a background thread's automatic tools out of the layout", () => {
    const hidden = openChatTab(oneChat, chatB, "pinned");
    const after = panel(["diff"], "diff");
    expect(follow(hidden, { before: none, after, byUser: false }).layout).toBe(hidden);
  });

  it("does not cover the group the user types in", () => {
    const layout = focused(beside("browser:1", "diff"), "diff");
    const change = {
      before: panel(["browser:1", "diff"], "diff"),
      after: panel(["browser:1", "diff"], "browser:1"),
      byUser: false,
    };
    expect(follow(layout, change, { typing: true }).layout).toBe(layout);
    expect(show(follow(layout, change).layout)).toEqual(["1: [a]", "2*: [browser:1] diff"]);
  });

  it("opens in the group whose menu asked", () => {
    const change = { before: panel(["diff"], "diff"), after: panel(["diff", "files"], "files") };
    expect(show(follow(beside("diff"), change, { askedPaneId: 1 }).layout)).toEqual([
      "1*: a [files]",
      "2: [diff]",
    ]);
  });

  it("opens a page beside the chat when a sync had already put it behind that chat", () => {
    const synced = openPaneTab(oneChat, tool("browser:1"), { paneId: 1, reveal: "none" });
    const change = {
      before: panel(["browser:1"], "browser:1", false),
      after: panel(["browser:1"], "browser:1"),
    };
    expect(show(follow(synced, change, { unseen: () => true }).layout)).toEqual([
      "1: [a]",
      "2*: [browser:1]",
    ]);
    // One the user saw there stays there.
    expect(show(follow(synced, change).layout)).toEqual(["1*: a [browser:1]"]);
  });

  it("closes the tab with its surface and says where it was", () => {
    const result = follow(beside("diff", "files"), {
      before: panel(["diff", "files"], "files"),
      after: panel(["diff"], "diff"),
      closing: true,
    });
    expect(show(result.layout)).toEqual(["1*: [a]", "2: [diff]"]);
    expect(result.closed).toMatchObject([{ tab: tool("files"), paneId: 2, index: 1 }]);
    expect(result.opened).toBeNull();
  });

  it("names the other thread's preview its own preview replaced, so its surface can go", () => {
    const other: ToolTab = { ...tool("file:other.ts"), threadRef: chatB.threadRef };
    const layout = openPaneTab(beside("diff"), other, { paneId: 2, mode: "preview" });
    const result = follow(openChatTab(layout, chatA, "route"), {
      before: panel(["diff"], "diff"),
      after: panel(["diff", "file:p.ts"], "file:p.ts"),
    });
    expect(show(result.layout)).toEqual(["1: [a]", "2*: diff [~file:p.ts]"]);
    expect(result.replaced).toEqual([other]);
  });
});

it("keeps each tool in the window that has it, and opens new ones in their chat's window", () => {
  const main = openChatTab(openChatTab(oneChat, chatB, "pinned"), tool("diff"), "pinned");
  const layouts = openPaneWindow({ layout: main, windows: [] }, chatA, null);
  const change = (before: PaneLayouts, from: SurfaceId[], ids: SurfaceId[], active: SurfaceId) =>
    followPanelChangeInWindows(
      before,
      {
        threadRef,
        before: panel(from, from.at(-1) ?? null),
        after: panel(ids, active),
        byUser: true,
        closing: false,
      },
      {
        sizeOf: () => size,
        isTyping: () => false,
        windowInUse: 1,
        askedPaneId: null,
        unseen: () => false,
        ownerChatKeys: new Set([chatTabKey(chatA)]),
        holdsFiles: (tab) => tab.surfaceId.startsWith("file"),
      },
    ).layouts;
  const shown = ({ layout, windows }: PaneLayouts) =>
    [layout, ...windows.map((entry) => entry.layout)].map(show);

  const withFile = change(layouts, ["diff"], ["diff", "file:p.ts"], "file:p.ts");
  expect(shown(withFile)).toEqual([["1*: b [diff]"], ["1001: [a]", "1002*: [~file:p.ts]"]]);
  // A tool that is open elsewhere shows there and is not opened twice.
  const diffAgain = change(withFile, ["diff", "file:p.ts"], ["diff", "file:p.ts"], "diff");
  expect(shown(diffAgain)).toEqual(shown(withFile));
  // A workspace that shows the same chat takes the tool when it asks.
  const workspace = {
    ...withFile,
    windows: withFile.windows.map((entry) => ({ ...entry, workspaceId: "w1", isHome: true })),
  };
  const moved = change(workspace, ["diff", "file:p.ts"], ["diff", "file:p.ts"], "diff");
  expect(shown(moved)).toEqual([["1*: [b]"], ["1001: [a]", "1002*: ~file:p.ts [diff]"]]);
  // It also does while only the main window has the chat.
  const beside = openPaneWindow({ layout: oneChat, windows: [] }, chatB, null);
  const inWorkspace = {
    ...beside,
    windows: beside.windows.map((entry) => ({ ...entry, workspaceId: "w1", isHome: true })),
  };
  const asked = change(inWorkspace, [], ["diff"], "diff");
  expect(shown(asked)[0]).toEqual(["1*: [a]"]);
  expect(shown(asked)[1]!.join()).toContain("[diff]");
  // A page cannot leave the main window, whichever window asked.
  const withPage = change(withFile, ["diff", "file:p.ts"], ["diff", "browser:1"], "browser:1");
  expect(shown(withPage)[0]).toEqual(["1*: b diff [browser:1]"]);
});

it("places an older version's open panel right of the chat, which keeps the focus", () => {
  const saved = panel(["diff", "files", "terminal:t"], "files");
  const placed = placeSavedPanel(oneChat, threadRef, saved, 1, size);
  expect(show(placed)).toEqual(["1*: [a]", "2: diff [files] terminal:t"]);
  const narrow = placeSavedPanel(oneChat, threadRef, saved, 1, { width: 500, height: 800 });
  expect(show(narrow)).toEqual(["1*: [a] diff files terminal:t"]);
  expect(placeSavedPanel(oneChat, threadRef, { ...saved, isOpen: false }, 1, size)).toBe(oneChat);
});

it("writes the tabs on screen back as the thread's panel", () => {
  const saved = panel(["diff", "files"], "diff");
  expect(panelOnScreen(saved, ["files", "diff"], "files")).toMatchObject({
    isOpen: true,
    activeSurfaceId: "files",
  });
  expect(panelOnScreen(saved, ["files", "diff"], null)).toBe(saved);
  expect(panelOnScreen(saved, [], null)).toMatchObject({ isOpen: false, activeSurfaceId: "diff" });
});
