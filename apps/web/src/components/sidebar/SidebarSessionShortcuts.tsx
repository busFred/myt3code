import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CalendarClockIcon, PlusIcon, PuzzleIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { Kbd } from "../ui/kbd";
import { SidebarMenuButton } from "../ui/sidebar";

export function SidebarSessionShortcuts(props: {
  onNewSession: (event: MouseEvent) => void;
  newSessionDisabled: boolean;
  shortcut: string | null | undefined;
  onOpenSettings: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-px">
      <SidebarMenuButton
        type="button"
        size="flush"
        disabled={props.newSessionDisabled}
        onClick={props.onNewSession}
      >
        <PlusIcon />
        <span>{gt`New session`}</span>
        {props.shortcut ? (
          <Kbd variant="outline" className="ms-auto">
            {props.shortcut}
          </Kbd>
        ) : null}
      </SidebarMenuButton>
      <SidebarMenuButton
        size="flush"
        render={<Link to="/settings/scheduled-tasks" onClick={props.onOpenSettings} />}
      >
        <CalendarClockIcon />
        <span>{gt`Scheduled tasks`}</span>
      </SidebarMenuButton>
      <SidebarMenuButton
        size="flush"
        render={<Link to="/settings/tools" onClick={props.onOpenSettings} />}
      >
        <PuzzleIcon />
        <span>{gt`Customizations`}</span>
      </SidebarMenuButton>
      <div aria-hidden className="mt-1.5 h-px bg-sidebar-border" />
    </div>
  );
}
