import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CalendarClockIcon, FolderPlusIcon, PlusIcon } from "lucide-react";
import { createContext, useContext, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";

export const SidebarShortcutsSlot = createContext<HTMLElement | null>(null);

export function SidebarSessionShortcuts(props: {
  onNewSession: (event: MouseEvent) => void;
  newSessionDisabled: boolean;
  shortcut: string | null | undefined;
  onNewProject: () => void;
  onOpenSettings: () => void;
}) {
  const gt = useGT();
  const slot = useContext(SidebarShortcutsSlot);
  const { isMobile } = useSidebarMobile();
  const session = gt`New session`;
  const project = gt`New project`;
  const scheduled = gt`Scheduled tasks`;
  const scheduledLink = <Link to="/settings/scheduled-tasks" onClick={props.onOpenSettings} />;

  if (isMobile) {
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

  if (!slot) return null;
  return createPortal(
    <>
      <span aria-hidden className="mx-1 h-3.5 w-px self-center bg-border" />
      <SharedTooltipTrigger
        side="bottom"
        label={props.shortcut ? `${session} (${props.shortcut})` : session}
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={session}
            disabled={props.newSessionDisabled}
            onClick={props.onNewSession}
          />
        }
      >
        <PlusIcon />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        side="bottom"
        label={project}
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={project}
            onClick={props.onNewProject}
          />
        }
      >
        <FolderPlusIcon />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        side="bottom"
        label={scheduled}
        render={
          <Button size="icon-sm" variant="ghost" aria-label={scheduled} render={scheduledLink} />
        }
      >
        <CalendarClockIcon />
      </SharedTooltipTrigger>
    </>,
    slot,
  );
}
