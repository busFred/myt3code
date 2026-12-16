import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ScopedThreadRef, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { DraftId } from "./composerDraftStore";
import type { ThreadRouteTarget } from "./threadRoutes";

const MAX_CHAT_PANES = 4;
const CHAT_PANE_GAP = 1;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 240;

export type ChatPaneDirection = "left" | "right" | "up" | "down";

const PersistedTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("server"), threadRef: ScopedThreadRef }),
  Schema.Struct({
    kind: Schema.Literal("draft"),
    draftId: TrimmedNonEmptyString.pipe(Schema.brand("DraftId")),
  }),
]);
const GroupId = Schema.Int.check(Schema.isGreaterThan(0));
const Tabs = Schema.NonEmptyArray(PersistedTarget);
const Pane = Schema.Struct({
  id: GroupId,
  tabs: Tabs,
  activeTabKey: Schema.String,
  previewTabKey: Schema.NullOr(Schema.String),
});

export type ChatPane = typeof Pane.Type;
export type ChatPaneNode = ChatPane | ChatPaneSplit;
export interface ChatPaneSplit {
  readonly direction: "horizontal" | "vertical";
  readonly children: readonly ChatPaneNode[];
  readonly sizes: readonly number[];
}

const LayoutFields = {
  focusedPaneId: Schema.NullOr(GroupId),
  maximized: Schema.Boolean,
};
const Sizes = Schema.Array(Schema.Finite);
function nodeSchema(depth: number): Schema.Codec<ChatPaneNode, unknown> {
  if (depth === 0) return Pane;
  return Schema.Union([
    Pane,
    Schema.Struct({
      direction: Schema.Literals(["horizontal", "vertical"]),
      children: Schema.Array(nodeSchema(depth - 1)),
      sizes: Sizes,
    }),
  ]);
}

const decodeLayout = Schema.decodeUnknownOption(
  Schema.Struct({ ...LayoutFields, root: Schema.NullOr(nodeSchema(MAX_CHAT_PANES - 1)) }),
  { onExcessProperty: "error" },
);
const decodeLegacyLayout = Schema.decodeUnknownOption(
  Schema.Struct({
    ...LayoutFields,
    panes: Schema.Array(
      Schema.Struct({
        id: GroupId,
        tabs: Tabs,
        activeTabKey: Schema.String,
        session: PersistedTarget,
      }),
    ),
    sizes: Sizes,
  }),
  { onExcessProperty: "error" },
);

export interface ChatPaneLayout {
  root: ChatPaneNode | null;
  focusedPaneId: number | null;
  maximized: boolean;
}

export const EMPTY_CHAT_PANE_LAYOUT: ChatPaneLayout = {
  root: null,
  focusedPaneId: null,
  maximized: false,
};

export function chatPanes(node: ChatPaneNode | null): ChatPane[] {
  return node === null ? [] : "children" in node ? node.children.flatMap(chatPanes) : [node];
}

function validSplits(node: ChatPaneNode): boolean {
  return (
    !("children" in node) ||
    (node.children.length >= 2 &&
      node.children.length === node.sizes.length &&
      node.sizes.every((size) => size > 0) &&
      Math.abs(node.sizes.reduce((sum, size) => sum + size, 0) - 1) <= 1e-6 &&
      node.children.every(validSplits))
  );
}

export function normalizeChatPaneLayout(value: unknown): ChatPaneLayout {
  const layout = Option.getOrNull(decodeLayout(value));
  if (!layout?.root || !validSplits(layout.root)) return EMPTY_CHAT_PANE_LAYOUT;
  const panes = chatPanes(layout.root);
  const ids = new Set(panes.map((pane) => pane.id));
  const keys = panes.flatMap((pane) => pane.tabs.map(chatTabKey));
  if (
    panes.length > MAX_CHAT_PANES ||
    ids.size !== panes.length ||
    layout.focusedPaneId === null ||
    !ids.has(layout.focusedPaneId) ||
    (panes.length === 1 && layout.maximized) ||
    new Set(keys).size !== keys.length ||
    panes.some(({ tabs, activeTabKey, previewTabKey }) => {
      const keys = tabs.map(chatTabKey);
      return (
        !keys.includes(activeTabKey) || (previewTabKey !== null && !keys.includes(previewTabKey))
      );
    })
  ) {
    return EMPTY_CHAT_PANE_LAYOUT;
  }
  return layout;
}

export function migrateChatPaneLayout(value: unknown): ChatPaneLayout {
  const legacy = Option.getOrNull(decodeLegacyLayout(value));
  if (
    !legacy ||
    legacy.panes.length !== legacy.sizes.length ||
    legacy.panes.some(
      ({ session, tabs }) => !tabs.some((tab) => chatTabKey(tab) === chatTabKey(session)),
    )
  )
    return EMPTY_CHAT_PANE_LAYOUT;
  const children = legacy.panes.map(({ session: _session, ...pane }) => ({
    ...pane,
    previewTabKey: null,
  }));
  return normalizeChatPaneLayout({
    root:
      children.length === 1 && Math.abs(legacy.sizes[0]! - 1) <= 1e-6
        ? children[0]
        : { direction: "horizontal", children, sizes: legacy.sizes },
    focusedPaneId: legacy.focusedPaneId,
    maximized: children.length > 1 && legacy.maximized,
  });
}

export function chatTabKey(target: ThreadRouteTarget): string {
  return target.kind === "draft"
    ? `draft:${target.draftId}`
    : `server:${scopedThreadKey(target.threadRef)}`;
}

export function activeChatTab(pane: ChatPane): ThreadRouteTarget {
  return pane.tabs.find((tab) => chatTabKey(tab) === pane.activeTabKey) ?? pane.tabs[0];
}

export function focusedChatPane(layout: ChatPaneLayout): ChatPane | undefined {
  return chatPanes(layout.root).find((pane) => pane.id === layout.focusedPaneId);
}

export function findChatPane(layout: ChatPaneLayout, target: ThreadRouteTarget) {
  const key = chatTabKey(target);
  return chatPanes(layout.root).find((pane) => pane.tabs.some((tab) => chatTabKey(tab) === key));
}

function mapNode(
  node: ChatPaneNode,
  update: (node: ChatPaneNode) => ChatPaneNode | null,
): ChatPaneNode | null {
  if (!("children" in node)) return update(node);
  const children: ChatPaneNode[] = [];
  const sizes: number[] = [];
  for (const [index, child] of node.children.entries()) {
    const mapped = mapNode(child, update);
    if (mapped !== null) {
      children.push(mapped);
      sizes.push(node.sizes[index]!);
    }
  }
  if (children.length === 1) return children[0]!;
  if (children.length === 0) return null;
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return update(
    children.every((child, index) => child === node.children[index]) &&
      children.length === node.children.length
      ? node
      : {
          ...node,
          children,
          sizes:
            sizes.length === node.sizes.length ? node.sizes : sizes.map((size) => size / total),
        },
  );
}

function updateNode(
  layout: ChatPaneLayout,
  update: (node: ChatPaneNode) => ChatPaneNode | null,
): ChatPaneLayout {
  const root = layout.root && mapNode(layout.root, update);
  return root === layout.root ? layout : { ...layout, root };
}

function putPane(layout: ChatPaneLayout, pane: ChatPane): ChatPaneLayout {
  return updateNode(layout, (node) => ("id" in node && node.id === pane.id ? pane : node));
}

function focusPane(layout: ChatPaneLayout, id: number): ChatPaneLayout {
  return layout.focusedPaneId === id ? layout : { ...layout, focusedPaneId: id, maximized: false };
}

function makePane(id: number, target: ThreadRouteTarget, preview: boolean): ChatPane {
  const key = chatTabKey(target);
  return { id, tabs: [target], activeTabKey: key, previewTabKey: preview ? key : null };
}

export function pinChatTab(layout: ChatPaneLayout, target: ThreadRouteTarget): ChatPaneLayout {
  const pane = findChatPane(layout, target);
  return pane && pane.previewTabKey === chatTabKey(target)
    ? putPane(layout, { ...pane, previewTabKey: null })
    : layout;
}

export function openChatTab(
  layout: ChatPaneLayout,
  target: ThreadRouteTarget,
  mode: "preview" | "pinned" | "route",
): ChatPaneLayout {
  const key = chatTabKey(target);
  const owner = findChatPane(layout, target);
  if (owner) {
    const focused = focusPane(layout, owner.id);
    const previewTabKey =
      mode === "pinned" && owner.previewTabKey === key ? null : owner.previewTabKey;
    return owner.activeTabKey === key && owner.previewTabKey === previewTabKey
      ? focused
      : putPane(focused, { ...owner, activeTabKey: key, previewTabKey });
  }
  const preview = mode === "preview";
  const pane = focusedChatPane(layout);
  if (!pane) return { root: makePane(1, target, preview), focusedPaneId: 1, maximized: false };
  const replaced = preview && pane.previewTabKey !== null;
  const tabs = replaced
    ? pane.tabs.map((tab) => (chatTabKey(tab) === pane.previewTabKey ? target : tab))
    : [...pane.tabs, target];
  return putPane(layout, {
    ...pane,
    tabs: [tabs[0]!, ...tabs.slice(1)],
    activeTabKey: key,
    previewTabKey: preview ? key : pane.previewTabKey,
  });
}

export function removeChatPane(layout: ChatPaneLayout, id: number): ChatPaneLayout {
  const before = chatPanes(layout.root);
  const index = before.findIndex((pane) => pane.id === id);
  if (index === -1) return layout;
  const next = updateNode(layout, (node) => ("id" in node && node.id === id ? null : node));
  if (next.root === null) return EMPTY_CHAT_PANE_LAYOUT;
  const remaining = before.filter((pane) => pane.id !== id);
  return {
    ...next,
    focusedPaneId: remaining[Math.min(index, remaining.length - 1)]!.id,
    maximized: false,
    ...(layout.focusedPaneId === id
      ? {}
      : {
          focusedPaneId: layout.focusedPaneId,
          maximized: remaining.length > 1 && layout.maximized,
        }),
  };
}

export function removeChatTab(layout: ChatPaneLayout, id: number, key: string): ChatPaneLayout {
  const pane = chatPanes(layout.root).find((pane) => pane.id === id);
  const index = pane?.tabs.findIndex((tab) => chatTabKey(tab) === key) ?? -1;
  if (!pane || index === -1) return layout;
  const [first, ...rest] = pane.tabs.filter((tab) => chatTabKey(tab) !== key);
  if (!first) return removeChatPane(layout, id);
  const tabs = [first, ...rest] as const;
  return putPane(layout, {
    ...pane,
    tabs,
    activeTabKey:
      pane.activeTabKey === key
        ? chatTabKey(tabs[Math.min(index, tabs.length - 1)]!)
        : pane.activeTabKey,
    previewTabKey: pane.previewTabKey === key ? null : pane.previewTabKey,
  });
}

export function moveChatTab(
  layout: ChatPaneLayout,
  target: ThreadRouteTarget,
  destinationId: number,
  index?: number,
): ChatPaneLayout {
  const pane = chatPanes(layout.root).find((pane) => pane.id === destinationId);
  if (!pane) return layout;
  const owner = findChatPane(layout, target);
  const key = chatTabKey(target);
  if (owner === pane && index === undefined) return openChatTab(layout, target, "pinned");
  const tabs = [...pane.tabs];
  const previousIndex = tabs.findIndex((tab) => chatTabKey(tab) === key);
  if (previousIndex !== -1) tabs.splice(previousIndex, 1);
  const slot = index ?? tabs.length;
  tabs.splice(previousIndex !== -1 && previousIndex < slot ? slot - 1 : slot, 0, target);
  const next = owner && owner !== pane ? removeChatTab(layout, owner.id, key) : layout;
  return putPane(focusPane(next, pane.id), {
    ...pane,
    tabs: [tabs[0]!, ...tabs.slice(1)],
    activeTabKey: key,
    previewTabKey: pane.previewTabKey === key ? null : pane.previewTabKey,
  });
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
  let next = layout;
  for (const pane of chatPanes(layout.root)) {
    for (const tab of pane.tabs) {
      const promoted = resolvePromotedChatTarget(tab, resolve);
      if (tab === promoted) continue;
      const key = chatTabKey(tab);
      const owner = findChatPane(next, promoted);
      if (owner) {
        next = removeChatTab(next, pane.id, key);
        continue;
      }
      const current = chatPanes(next.root).find(({ id }) => id === pane.id)!;
      const promotedKey = chatTabKey(promoted);
      const [first, ...rest] = current.tabs.map((tab) =>
        chatTabKey(tab) === key ? promoted : tab,
      );
      next = putPane(next, {
        ...current,
        tabs: [first!, ...rest],
        activeTabKey: current.activeTabKey === key ? promotedKey : current.activeTabKey,
        previewTabKey: current.previewTabKey === key ? promotedKey : current.previewTabKey,
      });
    }
  }
  return next;
}

type Size = { width: number; height: number };
type Rect = Size & { x: number; y: number };

export function chatPaneMinimum(node: ChatPaneNode): Size {
  if (!("children" in node)) return { width: MIN_WIDTH, height: MIN_HEIGHT };
  const children = node.children.map(chatPaneMinimum);
  const gap = (children.length - 1) * CHAT_PANE_GAP;
  return node.direction === "horizontal"
    ? {
        width: children.reduce((sum, size) => sum + size.width, gap),
        height: Math.max(...children.map((size) => size.height)),
      }
    : {
        width: Math.max(...children.map((size) => size.width)),
        height: children.reduce((sum, size) => sum + size.height, gap),
      };
}

export function chatPaneGeometry(root: ChatPaneNode, size: Size) {
  const groups: { pane: ChatPane; rect: Rect }[] = [];
  const dividers: {
    split: ChatPaneSplit;
    path: string;
    index: number;
    rect: Rect;
    space: number;
    lengths: number[];
    minima: number[];
  }[] = [];
  const visit = (node: ChatPaneNode, rect: Rect, path: string) => {
    if ("id" in node) {
      groups.push({ pane: node, rect });
      return;
    }
    const horizontal = node.direction === "horizontal";
    const axis = horizontal ? "width" : "height";
    const offset = horizontal ? "x" : "y";
    const space = Math.max(0, rect[axis] - CHAT_PANE_GAP * (node.children.length - 1));
    const minima = node.children.map((child) => chatPaneMinimum(child)[axis]);
    const minimumTotal = minima.reduce((sum, value) => sum + value, 0);
    const lengths: number[] = [];
    let cursor = rect[offset];
    let unused = space;
    let remainingMinimum = minimumTotal;
    let desiredEnd = 0;
    for (const [index, child] of node.children.entries()) {
      const minimum = minima[index]!;
      remainingMinimum -= minimum;
      desiredEnd += node.sizes[index]! * space;
      const length =
        index === node.children.length - 1
          ? unused
          : space < minimumTotal
            ? space * node.sizes[index]!
            : Math.max(minimum, Math.min(unused - remainingMinimum, desiredEnd - (space - unused)));
      lengths.push(length);
      visit(child, { ...rect, [axis]: length, [offset]: cursor }, `${path}.${index}`);
      cursor += length;
      unused -= length;
      if (index < node.children.length - 1) {
        dividers.push({
          split: node,
          path,
          index,
          rect: { ...rect, [axis]: CHAT_PANE_GAP, [offset]: cursor },
          space,
          lengths,
          minima,
        });
        cursor += CHAT_PANE_GAP;
      }
    }
  };
  visit(root, { x: 0, y: 0, ...size }, "root");
  groups.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  return { groups, dividers };
}

export function canAddChatPane(
  layout: ChatPaneLayout,
  id: number | null,
  direction: ChatPaneDirection,
  size: Size,
) {
  if (layout.root === null) return true;
  if (chatPanes(layout.root).length >= MAX_CHAT_PANES) return false;
  const minimum = chatPaneMinimum(layout.root);
  if (size.width < minimum.width || size.height < minimum.height) return false;
  const rect = chatPaneGeometry(layout.root, size).groups.find(({ pane }) => pane.id === id)?.rect;
  if (!rect) return false;
  const horizontal = direction === "left" || direction === "right";
  return (
    rect.width >= (horizontal ? MIN_WIDTH * 2 + CHAT_PANE_GAP : MIN_WIDTH) &&
    rect.height >= (horizontal ? MIN_HEIGHT : MIN_HEIGHT * 2 + CHAT_PANE_GAP)
  );
}

export function splitChatPane(
  layout: ChatPaneLayout,
  id: number | null,
  target: ThreadRouteTarget,
  direction: ChatPaneDirection,
  size: Size,
): ChatPaneLayout {
  if (layout.root === null) return openChatTab(layout, target, "pinned");
  const owner = findChatPane(layout, target);
  if (owner?.id === id && owner.tabs.length === 1) return openChatTab(layout, target, "pinned");
  const base = owner ? removeChatTab(layout, owner.id, chatTabKey(target)) : layout;
  if (!canAddChatPane(base, id, direction, size)) return layout;
  const ids = chatPanes(layout.root).map((pane) => pane.id);
  let nextId = 1;
  while (ids.includes(nextId)) nextId++;
  const pane = makePane(nextId, target, false);
  const split = updateNode(base, (node) =>
    "id" in node && node.id === id
      ? {
          direction: direction === "left" || direction === "right" ? "horizontal" : "vertical",
          children: direction === "left" || direction === "up" ? [pane, node] : [node, pane],
          sizes: [0.5, 0.5],
        }
      : node,
  );
  return focusPane(split, pane.id);
}

export function openSideChatTab(
  layout: ChatPaneLayout,
  parent: ThreadRouteTarget,
  target: ThreadRouteTarget,
  size: Size,
  mode: "preview" | "pinned" | "route",
): ChatPaneLayout {
  if (findChatPane(layout, target)) return openChatTab(layout, target, mode);
  const base = openChatTab(layout, parent, "route");
  const { groups } = chatPaneGeometry(base.root!, size);
  const { rect } = groups.find(({ pane }) => pane.id === base.focusedPaneId)!;
  const right = groups.find(
    ({ rect: other }) =>
      Math.abs(other.x - (rect.x + rect.width + CHAT_PANE_GAP)) < 0.01 &&
      other.y < rect.y + rect.height &&
      other.y + other.height > rect.y,
  );
  if (right) return openChatTab(focusPane(base, right.pane.id), target, mode);
  const split = splitChatPane(base, base.focusedPaneId, target, "right", size);
  if (split === base) return openChatTab(layout, target, mode);
  const pane = findChatPane(split, target)!;
  return mode === "preview"
    ? putPane(split, { ...pane, previewTabKey: chatTabKey(target) })
    : split;
}

export function resizeChatPanes(
  layout: ChatPaneLayout,
  split: ChatPaneSplit,
  sizes: readonly number[],
): ChatPaneLayout {
  return updateNode(layout, (node) => (node === split ? { ...split, sizes } : node));
}
