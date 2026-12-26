import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CalendarClockIcon, FolderPlusIcon, PlusIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { Kbd } from "../ui/kbd";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";

/** The phone-size session list starts with these; elsewhere they are at the tabs and on Projects and Tasks. */
export function SidebarSessionShortcuts(props: {
  onNewSession: (event: MouseEvent) => void;
  newSessionDisabled: boolean;
  shortcut: string | null | undefined;
  onNewProject: () => void;
  onOpenSettings: () => void;
}) {
  const gt = useGT();
  const { isMobile } = useSidebarMobile();
  const session = gt`New session`;
  const project = gt`New project`;
  const scheduled = gt`Scheduled tasks`;
  const scheduledLink = <Link to="/settings/scheduled-tasks" onClick={props.onOpenSettings} />;

  if (!isMobile) return null;
  return (
    <div className="flex flex-col gap-px border-b border-sidebar-border">
      <SidebarMenuButton
        type="button"
        size="flush"
        disabled={props.newSessionDisabled}
        onClick={props.onNewSession}
      >
        <PlusIcon />
        <span>{session}</span>
        {props.shortcut ? (
          <Kbd variant="outline" className="ms-auto">
            {props.shortcut}
          </Kbd>
        ) : null}
      </SidebarMenuButton>
      <SidebarMenuButton type="button" size="flush" onClick={props.onNewProject}>
        <FolderPlusIcon />
        <span>{project}</span>
      </SidebarMenuButton>
      <SidebarMenuButton size="flush" render={scheduledLink}>
        <CalendarClockIcon />
        <span>{scheduled}</span>
      </SidebarMenuButton>
    </div>
  );
}
