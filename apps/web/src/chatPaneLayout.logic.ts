import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { DraftId } from "./composerDraftStore";
import type { ThreadRouteTarget } from "./threadRoutes";

export const MAX_CHAT_PANES = 4;

export interface ChatPane {
  id: number;
  session: ThreadRouteTarget;
  tabs: ThreadRouteTarget[];
  activeTabKey: string;
}

export interface ChatPaneLayout {
  panes: ChatPane[];
  focusedPaneId: number | null;
  sizes: number[];
  maximized: boolean;
}

export const EMPTY_CHAT_PANE_LAYOUT: ChatPaneLayout = {
  panes: [],
  focusedPaneId: null,
  sizes: [],
  maximized: false,
};

export function chatTabKey(target: ThreadRouteTarget): string {
  return target.kind === "draft"
    ? `draft:${target.draftId}`
    : `server:${scopedThreadKey(target.threadRef)}`;
}

export function activeChatTab(pane: ChatPane): ThreadRouteTarget {
  return pane.tabs.find((tab) => chatTabKey(tab) === pane.activeTabKey) ?? pane.session;
}

export function focusedChatPane(layout: ChatPaneLayout): ChatPane | undefined {
  return layout.panes.find((pane) => pane.id === layout.focusedPaneId);
}

function makePane(id: number, session: ThreadRouteTarget, target: ThreadRouteTarget): ChatPane {
  const activeTabKey = chatTabKey(target);
  return {
    id,
    session,
    tabs: activeTabKey === chatTabKey(session) ? [session] : [session, target],
    activeTabKey,
  };
}

export function findChatPane(layout: ChatPaneLayout, target: ThreadRouteTarget) {
  const key = chatTabKey(target);
  return layout.panes.find((pane) => pane.tabs.some((tab) => chatTabKey(tab) === key));
}

function withoutTab(pane: ChatPane, key: string): ChatPane {
  return {
    ...pane,
    activeTabKey: pane.activeTabKey === key ? chatTabKey(pane.session) : pane.activeTabKey,
    tabs: pane.tabs.filter((tab) => chatTabKey(tab) !== key),
  };
}

export function syncChatPaneRoute(
  layout: ChatPaneLayout,
  target: ThreadRouteTarget,
  session: ThreadRouteTarget | null,
  promotedFrom: DraftId | null = null,
): ChatPaneLayout {
  const key = chatTabKey(target);
  const existing = findChatPane(layout, target);
  const promoted =
    promotedFrom === null
      ? undefined
      : findChatPane(layout, { kind: "draft", draftId: promotedFrom });
  const owner = session === null ? undefined : findChatPane(layout, session);

  if (promoted && existing === undefined) {
    return {
      ...layout,
      focusedPaneId: promoted.id,
      maximized: promoted.id === layout.focusedPaneId && layout.maximized,
      panes: layout.panes.map((pane) =>
        pane === promoted ? makePane(pane.id, target, target) : pane,
      ),
    };
  }

  if (existing && (session === null || chatTabKey(existing.session) === chatTabKey(session))) {
    if (existing.id === layout.focusedPaneId && existing.activeTabKey === key) return layout;
    return {
      ...layout,
      focusedPaneId: existing.id,
      maximized: existing.id === layout.focusedPaneId && layout.maximized,
      panes: layout.panes.map((pane) =>
        pane === existing ? { ...pane, activeTabKey: key } : pane,
      ),
    };
  }

  const root = session ?? target;
  if (layout.panes.length === 0) {
    return { ...layout, panes: [makePane(1, root, target)], focusedPaneId: 1, sizes: [1] };
  }

  // A persisted direct link may gain its ancestry when the shell arrives.
  const base =
    existing && owner && existing !== owner && chatTabKey(existing.session) === key
      ? removeChatPane(layout, existing.id)
      : layout;
  const destination = owner ?? existing ?? focusedChatPane(base) ?? base.panes[0]!;
  return {
    ...base,
    focusedPaneId: destination.id,
    maximized: destination.id === layout.focusedPaneId && layout.maximized,
    panes: base.panes.map((pane) => {
      if (pane === destination) {
        return owner
          ? { ...pane, tabs: [...pane.tabs, target], activeTabKey: key }
          : makePane(pane.id, root, target);
      }
      return pane === existing ? withoutTab(pane, key) : pane;
    }),
  };
}

export function addChatPane(
  layout: ChatPaneLayout,
  session: ThreadRouteTarget,
  target: ThreadRouteTarget,
): ChatPaneLayout {
  if (
    layout.panes.length >= MAX_CHAT_PANES ||
    findChatPane(layout, target) ||
    findChatPane(layout, session)
  ) {
    return layout;
  }
  const id = Math.max(0, ...layout.panes.map((pane) => pane.id)) + 1;
  const nextSize = 1 / (layout.panes.length + 1);
  return {
    ...layout,
    panes: [...layout.panes, makePane(id, session, target)],
    focusedPaneId: layout.focusedPaneId ?? id,
    sizes: [...layout.sizes.map((size) => size * (1 - nextSize)), nextSize],
  };
}

export function removeChatPane(layout: ChatPaneLayout, id: number): ChatPaneLayout {
  const index = layout.panes.findIndex((pane) => pane.id === id);
  if (index < 0 || layout.panes.length < 2) return layout;
  const panes = layout.panes.filter((pane) => pane.id !== id);
  const remainder = 1 - layout.sizes[index]!;
  const wasFocused = layout.focusedPaneId === id;
  return {
    panes,
    focusedPaneId: wasFocused ? panes[Math.min(index, panes.length - 1)]!.id : layout.focusedPaneId,
    sizes: layout.sizes.filter((_, i) => i !== index).map((size) => size / remainder),
    maximized: !wasFocused && layout.maximized,
  };
}

export function removeChatTab(layout: ChatPaneLayout, id: number, key: string): ChatPaneLayout {
  const pane = layout.panes.find((candidate) => candidate.id === id);
  if (
    !pane ||
    chatTabKey(pane.session) === key ||
    !pane.tabs.some((tab) => chatTabKey(tab) === key)
  ) {
    return layout;
  }
  return {
    ...layout,
    panes: layout.panes.map((candidate) =>
      candidate === pane ? withoutTab(pane, key) : candidate,
    ),
  };
}

export function resizeChatPanes(sizes: number[], index: number, leftSize: number): number[] {
  const left = sizes[index];
  const right = sizes[index + 1];
  if (left === undefined || right === undefined || !Number.isFinite(leftSize)) return sizes;
  const total = left + right;
  const minimum = Math.min(0.1, total / 2);
  const nextLeft = Math.max(minimum, Math.min(total - minimum, leftSize));
  if (nextLeft === left) return sizes;
  return sizes.map((size, i) =>
    i === index ? nextLeft : i === index + 1 ? total - nextLeft : size,
  );
}
