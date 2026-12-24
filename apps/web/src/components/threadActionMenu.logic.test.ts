import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSharedThreadMenuItems,
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});

describe("buildSharedThreadMenuItems", () => {
  it("leaves out what a thread cannot do and keeps the order of the rest", () => {
    const shared = {
      ...baseState,
      canFind: true,
      branch: "main",
      grouped: false,
      canMoveWorkspace: true,
      canContinueElsewhere: true,
      canShareWithGuest: true,
      canOpenToSide: true,
      confirmsDelete: true,
    };
    const ids = (state: Parameters<typeof buildSharedThreadMenuItems>[0]) =>
      buildSharedThreadMenuItems(state).map((item) =>
        item.separatorBefore ? `| ${item.id}` : item.id,
      );
    expect(ids({ ...shared, isSideChat: false })).toEqual([
      "find",
      "| open-to-side",
      "| pin",
      "snooze",
      "settle",
      "mark-unread",
      "| rename",
      "regenerate-title",
      "group",
      "move-workspace",
      "auto-settle",
      "| new-thread-on-branch",
      "continue-elsewhere",
      "share-guest",
      "copy-thread",
      "copy",
      "| archive",
      "delete",
    ]);
    expect(ids({ ...shared, canFind: false, isSideChat: true, canTurnIntoSession: true })).toEqual([
      "open-to-side",
      "| settle",
      "mark-unread",
      "| rename",
      "regenerate-title",
      "turn-into-session",
      "| copy-thread",
      "copy",
      "| delete",
    ]);
  });
});
