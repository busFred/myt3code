import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { Clock3Icon, GlobeIcon, PauseIcon, PlusIcon } from "lucide-react";
import { lazy, type MouseEvent, Suspense } from "react";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useProjects } from "../../state/entities";
import { environmentIdsKey } from "../../state/environmentAtomList";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import {
  scheduledTaskCreatePermissionsAtom,
  scheduledTasksListAtom,
} from "../../state/scheduledTasks";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { workspaceMembership } from "../../workspaces/members";
import type { Workspace } from "../../workspaces/types";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { useScheduledTaskActions } from "../settings/useScheduledTaskActions";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { compareTaskRows, taskRowState } from "./scheduledTasks.logic";
import { SidebarDot } from "./SidebarStatusDot";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

// The form belongs to the settings page, which is not part of the first download.
const TaskEditorDialog = lazy(() =>
  import("../settings/ScheduledTasksSettings").then((module) => ({
    default: module.ScheduledTaskEditorDialog,
  })),
);

const ALL_PLACES = {};
const keepScope = () => {};

/** What the form was opened for. The task stays as it was then; the form follows the live one. */
export interface OpenTaskEditor {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly projectId?: ProjectId | undefined;
}

/**
 * The form of the settings page. The session list holds it above its tabs and rows, which come and go
 * with a machine's connection, or what was typed would go with them.
 */
export function SidebarTaskEditor(props: { open: OpenTaskEditor; onClose: () => void }) {
  const { environmentId, task, projectId } = props.open;
  return (
    <SettingsScopeProvider search={ALL_PLACES} onChange={keepScope}>
      <Suspense fallback={null}>
        <TaskEditorDialog
          initialEnvironmentId={environmentId}
          task={task}
          template={projectId === undefined ? undefined : { projectId }}
          onClose={props.onClose}
        />
      </Suspense>
    </SettingsScopeProvider>
  );
}

/** Adds a task; in a workspace's window for one of its projects, if a connected machine has one. */
export function NewTaskButton({
  workspace,
  onOpenEditor,
}: {
  workspace: Workspace | null;
  onOpenEditor: (open: OpenTaskEditor) => void;
}) {
  const gt = useGT();
  const projects = useProjects();
  const connectedIds = useConnectedEnvironmentIds();
  const primaryId = usePrimaryEnvironmentId();
  const permissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(environmentIdsKey(connectedIds)),
  );
  const permitted = connectedIds.filter((_id, index) => permissions[index]);
  const machines = permitted.toSorted(
    (left, right) => Number(right === primaryId) - Number(left === primaryId),
  );
  const onClick = () => {
    const has = workspace === null ? null : workspaceMembership(workspace, projects).has;
    const own = has
      ? machines.flatMap((id) =>
          projects.filter(
            (project) => project.environmentId === id && project.archivedAt == null && has(project),
          ),
        )[0]
      : undefined;
    const environmentId = own?.environmentId ?? machines[0];
    if (environmentId !== undefined) {
      onOpenEditor({ environmentId, task: null, projectId: own?.id });
    }
  };
  return (
    <SidebarHeaderIconButton
      label={gt`New task`}
      disabled={machines.length === 0}
      onClick={onClick}
    >
      <PlusIcon />
    </SidebarHeaderIconButton>
  );
}

/** The scheduled tasks of every connected machine, in place of the project folders. */
export function SidebarTaskList(props: {
  id: string;
  labelledBy: string;
  /** In a workspace's window only its projects' tasks are listed. */
  workspace: Workspace | null;
  excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  onOpenEditor: (open: OpenTaskEditor) => void;
}) {
  const connectedIds = useConnectedEnvironmentIds().filter(
    (id) => !props.excludedEnvironmentIds.has(id),
  );
  const results = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const projects = useProjects();
  const labels = new Map(
    useEnvironmentIdentities().map(({ environmentId, label }) => [environmentId, label] as const),
  );
  const has = props.workspace === null ? null : workspaceMembership(props.workspace, projects).has;
  const lists = connectedIds.map((environmentId, index) => {
    const result = results[index]!;
    return { environmentId, result, data: AsyncResult.getOrElse(result, () => null) };
  });
  const rows = lists
    .flatMap(({ environmentId, data }) =>
      (data?.tasks ?? [])
        .filter((task) => has === null || has({ environmentId, id: task.projectId }))
        .map((task) => ({ environmentId, task })),
    )
    .toSorted((left, right) => compareTaskRows(left.task, right.task));
  const failed = lists.filter(({ result, data }) => data === null && result._tag === "Failure");
  const loading = lists.some(({ result, data }) => data === null && result._tag !== "Failure");
  return (
    <div role="tabpanel" id={props.id} aria-labelledby={props.labelledBy}>
      <ul>
        {rows.map(({ environmentId, task }) => (
          <TaskRow
            key={`${environmentId}:${task.id}`}
            environmentId={environmentId}
            task={task}
            project={projects.find(
              (project) => project.environmentId === environmentId && project.id === task.projectId,
            )}
            onEdit={() => props.onOpenEditor({ environmentId, task })}
            machine={connectedIds.length > 1 ? (labels.get(environmentId) ?? null) : null}
          />
        ))}
      </ul>
      {failed.map(({ environmentId }) => (
        <p key={environmentId} className="px-2 py-2 text-xs text-sidebar-muted-foreground">
          <T>
            Could not load the tasks on{" "}
            <Var>
              <span dir="auto">{labels.get(environmentId) ?? environmentId}</span>
            </Var>
          </T>
        </p>
      ))}
      {rows.length === 0 && failed.length === 0 && !loading ? (
        <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
          <T>No tasks yet</T>
        </p>
      ) : null}
    </div>
  );
}

function TaskRow({
  environmentId,
  task,
  project,
  machine,
  onEdit,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask;
  project: { readonly title: string; readonly isScratch?: boolean | undefined } | undefined;
  /** Null while there is only one machine. */
  machine: string | null;
  onEdit: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const { busy, act } = useScheduledTaskActions(environmentId, task);
  const state = taskRowState(task, Date.parse(`${nowMinute}:00.000Z`), timestampFormat, messages);
  const lastThreadId = task.lastThreadId ?? task.threadId;
  const isWebhook = task.schedule.type === "webhook";
  const problem =
    task.blockedByPolicy ??
    task.lastRunError ??
    (task.pausedWhileSettled === true ? gt`Paused while the thread is settled` : null);
  const projectName =
    project === undefined
      ? gt`Unknown project`
      : project.isScratch
        ? gt`No project`
        : project.title;
  const place = (
    <>
      <span dir="auto">{projectName}</span>
      {machine === null ? null : (
        <>
          {" · "}
          <span dir="auto">{machine}</span>
        </>
      )}
    </>
  );
  const Icon = state.paused ? PauseIcon : isWebhook ? GlobeIcon : Clock3Icon;

  const onContextMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const blocked = busy || !canOperate;
    const clicked = await readLocalApi()?.contextMenu.show(
      [
        ...(isWebhook ? [] : [{ id: "run" as const, label: gt`Run now`, disabled: blocked }]),
        {
          id: "toggle",
          label: task.enabled
            ? gt({ context: "verb, pause the scheduled task" })`Pause`
            : gt({ context: "verb, resume the scheduled task" })`Resume`,
          disabled: blocked,
        },
        { id: "edit", label: gt({ context: "verb, edit the scheduled task" })`Edit…` },
        { id: "open", label: gt`Open last session`, disabled: lastThreadId === null },
        {
          id: "delete",
          label: gt({ context: "verb, delete the scheduled task" })`Delete…`,
          separatorBefore: true,
          destructive: true,
          disabled: blocked,
        },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === "edit") onEdit();
    else if (clicked === "open" && lastThreadId !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, lastThreadId)),
      });
    } else if (clicked === "run" || clicked === "toggle" || clicked === "delete") {
      void act(clicked);
    }
  };

  return (
    <li className="border-b border-sidebar-border">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            data-sidebar-row={`task:${environmentId}:${task.id}`}
            className={cn(
              "flex w-full cursor-pointer items-start gap-2 py-1.25 ps-2 pe-2.5 text-start text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              // Muted text is as dark as other text at full contrast; this stays gray there too.
              state.paused && "*:opacity-60",
            )}
            onClick={onEdit}
            onContextMenu={(event) => void onContextMenu(event)}
          />
        }
        label={
          <>
            <span className="block" dir="auto">
              {task.title}
            </span>
            <span className="block">{place}</span>
            {problem ? <span className="block">{problem}</span> : null}
          </>
        }
      >
        <Icon aria-hidden className="mt-0.25 size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-4.5 font-medium" dir="auto">
            {task.title}
          </span>
          <span className="flex items-center gap-1.25 text-xs leading-4.5">
            <span className="min-w-0 flex-1 truncate text-secondary-label">{place}</span>
            <span className="flex shrink-0 items-center gap-1.25 tabular-nums">
              {state.dot ? <SidebarDot dot={state.dot} /> : null}
              {state.label}
              {state.dot === "unread" ? (
                <span className="sr-only">
                  <T>The last run succeeded</T>
                </span>
              ) : null}
            </span>
          </span>
        </span>
      </SharedTooltipTrigger>
    </li>
  );
}
