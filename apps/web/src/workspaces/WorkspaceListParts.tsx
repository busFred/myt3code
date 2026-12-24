import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { resolveSidebarStatusDot } from "../components/sidebar/SidebarStatusDot";
import {
  type SessionShelfPreferences,
  SessionShelfBar,
} from "../components/sidebar/SidebarSessionShelves";
import {
  SidebarAgentIcon,
  type SidebarProviderEntry,
} from "../components/sidebar/SidebarThreadRow";
import { editWorkspace } from "./data";
import type { UnreachableProject } from "./members";
import type { WorkspaceId } from "./types";
import { AwayProjectIcon } from "./WorkspaceDialog";

/** The threads hidden in this workspace, only there while something is. */
export function HiddenShelf({
  workspaceId,
  threads,
  preferences,
  providerOf,
}: {
  readonly workspaceId: WorkspaceId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly preferences: SessionShelfPreferences;
  readonly providerOf: (thread: EnvironmentThreadShell) => SidebarProviderEntry | null;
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
            className="flex items-center gap-2 py-1.25 ps-2 pe-2.5 text-sm font-medium"
          >
            <SidebarAgentIcon
              dot={resolveSidebarStatusDot(resolveThreadListRowStatus(thread), false)}
              provider={providerOf(thread)}
            />
            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere" dir="auto">
              {thread.title}
            </span>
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
    <li key={`workspace-away:${project.key}`} className="mt-px list-none">
      <div className="flex h-7 items-center gap-1.5 rounded-(--control-radius) bg-sidebar-muted-foreground/12 ps-6 pe-1.5 text-sm font-semibold text-sidebar-muted-foreground">
        <AwayProjectIcon name={project.name} />
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {project.name}
        </span>
      </div>
      <div className="ms-2 flex items-center gap-2 border-s-2 border-b border-s-sidebar-muted-foreground/60 border-b-sidebar-border py-1.25 ps-4 pe-2.5 text-xs text-sidebar-muted-foreground">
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
