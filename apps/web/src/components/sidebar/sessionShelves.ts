import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import type { MouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { readLocalApi } from "../../localApi";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { groupSidebarThreadsByProject } from "../Sidebar.logic";

const shelfNames = ["snoozed", "settled", "archive"] as const;
export type SessionShelf = (typeof shelfNames)[number];
const HiddenShelves = Schema.Array(Schema.Literals(shelfNames));
const CollapsedFolders = Schema.Array(Schema.String);

export function useSessionShelfPreferences() {
  const gt = useGT();
  const [hidden, setHidden] = useLocalStorage(
    "t3code:sidebar:hidden-session-shelves",
    [],
    HiddenShelves,
  );
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code:sidebar:collapsed-shelf-folders",
    [],
    CollapsedFolders,
  );
  const labels = {
    snoozed: gt({ context: "sidebar section" })`Snoozed`,
    settled: gt({ context: "sidebar section" })`Settled`,
    archive: gt`Archive`,
  };
  const onContextMenu = async (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const selected = await readLocalApi()?.contextMenu.show(
      shelfNames.map((id) => ({ id, label: labels[id], checked: !hidden.includes(id) })),
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (selected)
      setHidden((current) =>
        current.includes(selected)
          ? current.filter((id) => id !== selected)
          : [...current, selected],
      );
  };
  return {
    labels,
    hidden,
    onContextMenu,
    collapsed,
    toggleFolder: (key: string) =>
      setCollapsed((current) =>
        current.includes(key)
          ? current.filter((item) => item !== key)
          : [...current, key].slice(-200),
      ),
  };
}

export function bySessionActivity(threads: readonly EnvironmentThreadShell[]) {
  return threads
    .map((thread) => ({
      thread,
      time: Date.parse(resolveThreadActivityTimestamp(thread) ?? thread.createdAt),
    }))
    .sort((a, b) => b.time - a.time)
    .map(({ thread }) => thread);
}

export function sessionShelfFolders(
  shelf: SessionShelf,
  projects: readonly SidebarProjectSnapshot[],
  threads: readonly EnvironmentThreadShell[],
  collapsed: readonly string[],
) {
  if (!threads.length) return [];
  return groupSidebarThreadsByProject(projects, threads, () => false).map(({ group, threads }) => {
    const rowId = `folder:${shelf}:${group.projectKey}`;
    const closed = collapsed.includes(rowId);
    const sorted = closed ? [] : shelf === "settled" ? threads : bySessionActivity(threads);
    return {
      group,
      rowId,
      collapsed: closed,
      count: threads.length,
      threads: shelf === "archive" ? sorted : adjacentGroupMembers(sorted),
    };
  });
}
