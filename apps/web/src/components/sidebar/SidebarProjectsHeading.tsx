import { T, useGT } from "gt-react";
import { FolderPlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

/** Above the project folders in the VS Code-like layout. The filter narrows the whole list. */
export function SidebarProjectsHeading(props: {
  projectScope: ReactNode;
  onAddProject: () => void;
  className?: string | undefined;
}) {
  const gt = useGT();
  return (
    <li
      className={cn(
        "isolate flex h-8 shrink-0 list-none items-center gap-1 ps-1.5",
        props.className,
      )}
    >
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-sidebar-foreground">
        <T context="heading of the project folders">Projects</T>
      </h2>
      <div className="flex shrink-0 items-center">
        {props.projectScope}
        <SidebarHeaderIconButton label={gt`Add project`} onClick={props.onAddProject}>
          <FolderPlusIcon />
        </SidebarHeaderIconButton>
      </div>
    </li>
  );
}
