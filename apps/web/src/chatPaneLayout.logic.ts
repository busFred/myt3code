import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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

const PersistedTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("server"), threadRef: ScopedThreadRef }),
  Schema.Struct({
    kind: Schema.Literal("draft"),
    draftId: Schema.NonEmptyString.pipe(Schema.brand("DraftId")),
  }),
]);

const decodeLayout = Schema.decodeUnknownOption(
  Schema.Struct({
    panes: Schema.mutable(
      Schema.Array(
        Schema.Struct({
          id: Schema.Int,
          session: PersistedTarget,
          tabs: Schema.mutable(Schema.Array(PersistedTarget)),
          activeTabKey: Schema.String,
        }),
      ),
    ),
    focusedPaneId: Schema.NullOr(Schema.Int),
    sizes: Schema.mutable(Schema.Array(Schema.Finite)),
    maximized: Schema.Boolean,
  }),
);

export function normalizeChatPaneLayout(value: unknown): ChatPaneLayout {
  const layout = Option.getOrNull(decodeLayout(value));
  if (!layout || layout.panes.length === 0) return EMPTY_CHAT_PANE_LAYOUT;
  const { panes, sizes, focusedPaneId } = layout;
  const ids = new Set(panes.map((pane) => pane.id));
  const keys = panes.flatMap((pane) => pane.tabs.map(chatTabKey));
  if (
    panes.length > MAX_CHAT_PANES ||
    ids.size !== panes.length ||
    focusedPaneId === null ||
    !ids.has(focusedPaneId) ||
    sizes.length !== panes.length ||
    sizes.some((size) => size <= 0) ||
    Math.abs(sizes.reduce((sum, size) => sum + size, 0) - 1) > 1e-9 ||
    new Set(keys).size !== keys.length ||
    panes.some(({ id, tabs, session, activeTabKey }) => {
      const tabKeys = tabs.map(chatTabKey);
      return id <= 0 || !tabKeys.includes(chatTabKey(session)) || !tabKeys.includes(activeTabKey);
    })
  ) {
    return EMPTY_CHAT_PANE_LAYOUT;
  }
  return layout;
}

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
): ChatPaneLayout {
  const key = chatTabKey(target);
  const existing = findChatPane(layout, target);
  const owner = session === null ? undefined : findChatPane(layout, session);

  if (existing && (session === null || existing === owner)) {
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

export function resolvePromotedChatTarget(
  target: ThreadRouteTarget,
  resolve: (draftId: DraftId) => ScopedThreadRef | null,
): ThreadRouteTarget {
  const threadRef = target.kind === "draft" ? resolve(target.draftId) : null;
  return threadRef ? { kind: "server", threadRef } : target;
}

export function reconcilePromotedChatPanes(
  layout: ChatPaneLayout,
  resolve: (draftId: DraftId) => ScopedThreadRef | null,
): ChatPaneLayout {
  const seen = new Set(
    layout.panes.flatMap((pane) =>
      pane.tabs.filter((tab) => tab.kind === "server").map(chatTabKey),
    ),
  );
  let next = layout;
  for (const pane of layout.panes) {
    let changed = false;
    let session = pane.session;
    let activeTabKey = pane.activeTabKey;
    const tabs = pane.tabs.flatMap((tab) => {
      const promoted = resolvePromotedChatTarget(tab, resolve);
      if (tab === promoted) return [tab];
      changed = true;
      const key = chatTabKey(promoted);
      if (chatTabKey(tab) === chatTabKey(session)) session = promoted;
      if (chatTabKey(tab) === activeTabKey) activeTabKey = key;
      if (seen.has(key)) return [];
      seen.add(key);
      return [promoted];
    });
    if (!changed) continue;
    if (tabs.length === 0) {
      next = removeChatPane(next, pane.id);
      continue;
    }
    const keys = tabs.map(chatTabKey);
    if (!keys.includes(chatTabKey(session))) session = tabs[0]!;
    if (!keys.includes(activeTabKey)) activeTabKey = chatTabKey(session);
    next = {
      ...next,
      panes: next.panes.map((current) =>
        current === pane ? { ...pane, session, tabs, activeTabKey } : current,
      ),
    };
  }
  return next;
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
  const ids = layout.panes.map((pane) => pane.id);
  let id = Math.max(0, ...ids) + 1;
  if (!Number.isSafeInteger(id)) {
    id = 1;
    while (ids.includes(id)) id++;
  }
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
  const sizes = layout.sizes.filter((_, i) => i !== index);
  const remainder = sizes.reduce((sum, size) => sum + size, 0);
  const wasFocused = layout.focusedPaneId === id;
  return {
    panes,
    focusedPaneId: wasFocused ? panes[Math.min(index, panes.length - 1)]!.id : layout.focusedPaneId,
    sizes: sizes.map((size) => size / remainder),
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
