import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { resolveSidebarStatusDot, SidebarRowEnd } from "../components/sidebar/SidebarStatusDot";
import {
  type SessionShelfPreferences,
  SessionShelfBar,
} from "../components/sidebar/SidebarSessionShelves";
import { SIDEBAR_BAND_CLASS_NAME } from "../components/sidebar/SidebarSectionLine";
import { SESSION_ROW_START } from "../components/sidebar/sessionRowStart";
import { cn } from "~/lib/utils";
import { editWorkspace } from "./data";
import type { UnreachableProject } from "./members";
import type { WorkspaceId } from "./types";
import { AwayProjectIcon } from "./WorkspaceDialog";

/** The threads hidden in this workspace, only there while something is. */
export function HiddenShelf({
  workspaceId,
  threads,
  preferences,
}: {
  readonly workspaceId: WorkspaceId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly preferences: SessionShelfPreferences;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  if (threads.length === 0) return null;
  return (
    <SessionShelfBar
      shelf="hidden"
      label={gt({ context: "sidebar section, threads hidden in this workspace" })`Hidden`}
      preferences={preferences}
      count={threads.length}
      expanded={expanded}
      onToggle={() => setExpanded((value) => !value)}
    >
      {threads.map((thread) => {
        const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        return (
          <li
            key={threadKey}
            className={cn(
              "relative flex items-start gap-2 py-1.25 pe-2.5 text-sm leading-4.5 font-medium",
              SESSION_ROW_START.list.title,
            )}
          >
            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere" dir="auto">
              {thread.title}
            </span>
            <SidebarRowEnd
              dot={resolveSidebarStatusDot(resolveThreadListRowStatus(thread), false)}
            />
            <button
              type="button"
              aria-label={gt`Show ${{ title: thread.title }} in this workspace again`}
              className="shrink-0 cursor-pointer rounded-sm px-1 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11"
              onClick={() => editWorkspace(workspaceId, { kind: "showThread", threadKey })}
            >
              <T context="verb, show the thread again">Show</T>
            </button>
          </li>
        );
      })}
    </SessionShelfBar>
  );
}

/** Projects of the workspace that are only on machines this computer is not connected to. */
export function UnreachableProjects({
  projects,
}: {
  readonly projects: ReadonlyArray<UnreachableProject>;
}) {
  const navigate = useNavigate();
  return projects.map(({ project, machine }) => (
    <li key={`workspace-away:${project.key}`} className={SIDEBAR_BAND_CLASS_NAME}>
      <div className="flex h-7.25 items-center gap-1.5 border-b border-sidebar-border bg-sidebar-muted-foreground/12 ps-6 pe-1.5 text-sm font-semibold text-sidebar-muted-foreground">
        <AwayProjectIcon name={project.name} />
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {project.name}
        </span>
      </div>
      <div className="ms-2.75 flex items-center gap-2 border-s-2 border-sidebar-muted-foreground/60 py-1.25 ps-4.25 pe-2.5 text-xs text-sidebar-muted-foreground">
        <span className="min-w-0 flex-1">
          {machine === null ? (
            <T>Not found any more</T>
          ) : (
            <T>
              On <Var>{machine.label}</Var>, not connected
            </T>
          )}
        </span>
        {machine === null ? null : (
          <button
            type="button"
            className="shrink-0 cursor-pointer rounded-sm px-1 font-semibold text-sidebar-foreground outline-none hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11"
            onClick={() => void navigate({ to: "/settings/connections" })}
          >
            <T context="verb, connect to the machine">Connect</T>
          </button>
        )}
      </div>
    </li>
  ));
}
