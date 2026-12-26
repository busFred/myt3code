import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState, type ReactNode, type Ref } from "react";

import { ToolbarOverflow, type ToolbarItem } from "../ToolbarOverflow";
import { MenuItem, MenuItemLabel } from "../ui/menu";
import { GuestShareIndicator } from "./GuestShareControls";
import { ThreadHeaderMachineLoad, ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadHeaderVisible } from "./ThreadHeaderVisible";
import { ThreadMenuRows } from "./ThreadMenuRows";

const LEAVE_ORDER = ["machine-load", "linked", "changes", "scripts", "guest-share"];

/** What follows the title in the VS Code-like layout's chat header. */
export function ChatHeaderActions({
  environmentId,
  sharedThreadRef,
  linkedItems,
  linkedItemsRef,
  changes,
  scripts,
  openIn,
}: {
  environmentId: EnvironmentId;
  sharedThreadRef: ScopedThreadRef | null;
  /** The element the branch selector puts the thread's linked items in, and its ref. */
  linkedItems: HTMLElement | null;
  linkedItemsRef: Ref<HTMLDivElement>;
  changes: ReactNode;
  scripts: ReactNode;
  /** Always in the ⋯ menu. */
  openIn: ReactNode;
}) {
  const items: ToolbarItem[] = [];
  if (sharedThreadRef) {
    items.push({
      id: "guest-share",
      content: <GuestShareIndicator threadRef={sharedThreadRef} />,
    });
  }
  if (changes) {
    items.push({
      id: "changes",
      content: <ThreadHeaderVisible>{changes}</ThreadHeaderVisible>,
      menu: changes,
    });
  }
  items.push({
    id: "linked",
    slotRef: linkedItemsRef,
    menu: <LinkedItemsMenuRows badges={linkedItems} />,
  });
  items.push({
    id: "machine-load",
    content: <ThreadHeaderMachineLoad environmentId={environmentId} />,
    menu: <ThreadDetailsMachineLoad environmentId={environmentId} display="menu" />,
  });
  if (scripts) {
    items.push({ id: "scripts", content: scripts });
  }
  if (openIn) {
    items.push({ id: "open-in", content: openIn, menuOnly: true });
  }
  return (
    <ToolbarOverflow
      items={items}
      leaveOrder={LEAVE_ORDER}
      density="compact"
      menuEnd={sharedThreadRef ? <ThreadMenuRows /> : null}
      className="[-webkit-app-region:no-drag]"
      onContextMenu={(event) => event.stopPropagation()}
    />
  );
}

/** Each row presses the badge it stands for, which knows where its link opens. */
function LinkedItemsMenuRows({ badges }: { badges: HTMLElement | null }) {
  const [rows] = useState(() =>
    [...(badges?.querySelectorAll<HTMLElement>("button, a") ?? [])].map((badge) => ({
      badge,
      label: badge.getAttribute("aria-label") ?? badge.textContent,
    })),
  );
  return rows.map(({ badge, label }) => (
    <MenuItem key={label} onClick={() => badge.click()}>
      <MenuItemLabel>{label}</MenuItemLabel>
    </MenuItem>
  ));
}
