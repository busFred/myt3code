import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useState, type ReactNode, type Ref } from "react";

import { ToolbarOverflow, type ToolbarItem } from "../ToolbarOverflow";
import { MenuItem, MenuItemLabel } from "../ui/menu";
import { GuestShareIndicator } from "./GuestShareControls";
import { ThreadHeaderMachineLoad, ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadHeaderVisible } from "./ThreadHeaderVisible";
import { ThreadMenuRows } from "./ThreadMenuRows";

/** The branch always stays, and shrinks once everything else has left. */
const LEAVE_ORDER = ["machine-load", "linked", "changes", "scripts", "guest-share", "folder"];

/** What follows the title in the VS Code-like layout's chat header. */
export function ChatHeaderActions({
  environmentId,
  sharedThreadRef,
  branch,
  folder,
  linkedItems,
  linkedItemsRef,
  changes,
  scripts,
  openIn,
}: {
  environmentId: EnvironmentId;
  sharedThreadRef: ScopedThreadRef | null;
  branch: ReactNode;
  folder: ReactNode;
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
  if (branch) items.push({ id: "branch", content: branch, shrinks: true });
  if (folder) items.push({ id: "folder", content: folder, attached: branch != null });
  if (changes) {
    items.push({
      id: "changes",
      attached: true,
      content: <ThreadHeaderVisible>{changes}</ThreadHeaderVisible>,
      menu: changes,
    });
  }
  if (branch) {
    items.push({
      id: "linked",
      slotRef: linkedItemsRef,
      menu: <LinkedItemsMenuRows badges={linkedItems} />,
    });
  }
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
