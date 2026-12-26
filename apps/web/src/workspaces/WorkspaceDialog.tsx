import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { XIcon, MessageSquareDashedIcon } from "lucide-react";
import { useState } from "react";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { cn } from "../lib/utils";
import { useQuietThreadShells } from "../state/entities";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { createWorkspace, editWorkspace, useWorkspace } from "./data";
import {
  addThreadChanges,
  projectChanges,
  workspaceProjectsOf,
  holdsNoProject,
  NO_PROJECT_ENTRY,
  noProjectChanges,
} from "./members";
import { awayRows, type Difference, type ProjectRow, projectRows } from "./projectRows";
import { listedId } from "./sameProject";
import { SessionPicker } from "./SessionPicker";
import { checkRoom } from "./threadMenu";
import type { Workspace, WorkspaceId } from "./types";
import { useSidebarWorkspaceProjects } from "./useWorkspaceProjects";
import { workspaceNameField } from "./workspaceName.logic";

const NO_PROJECTS = { projects: [] };

const threadKeyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** Makes a workspace, or changes the name, projects and single sessions of `workspace`. */
export function WorkspaceDialog({
  workspace: opened,
  initialThreads = [],
  onClose,
  onCreated,
}: {
  readonly workspace: Workspace | null;
  /** Scoped thread keys a new workspace starts with. */
  readonly initialThreads?: ReadonlyArray<string>;
  readonly onClose: () => void;
  readonly onCreated?: (id: WorkspaceId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  // As it is now: what was ticked or renamed elsewhere since it was opened must not be undone.
  const workspace = useWorkspace(opened?.id ?? null) ?? opened;
  const { groups, projects, loadedMachines, machineLabel } = useSidebarWorkspaceProjects();
  const threads = useQuietThreadShells(false);
  const rows = projectRows(groups, projects, workspace ?? NO_PROJECTS);
  const away = workspace === null ? [] : awayRows(workspace, projects, loadedMachines);
  // Only what the user changed, by group, so a project that is read later is never taken for one
  // that was unticked. The latest is last: the name follows that order.
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState(initialThreads);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  // Null until the user types: until then the field shows the workspace's name now, which another
  // machine can change meanwhile, or the suggestion.
  const [typedName, setTypedName] = useState<string | null>(null);

  const order = [...changed.keys()];
  const changeOf = (row: ProjectRow<SidebarProjectSnapshot>) =>
    Math.max(...row.groups.map((group) => order.indexOf(group.projectKey)));
  const isTicked = (row: ProjectRow<SidebarProjectSnapshot>) =>
    changed.get(order[changeOf(row)] ?? "") ?? row.held;
  const tickedRows = rows
    .filter(isTicked)
    .toSorted((left, right) => changeOf(left) - changeOf(right));
  // Null until the user changes it, for the same reason.
  const [changedNoProject, setChangedNoProject] = useState<boolean | null>(null);
  const noProject = changedNoProject ?? (workspace !== null && holdsNoProject(workspace));
  const keptAway = away.filter((row) => !row.keys.some((key) => dropped.has(key)));

  const threadByKey = new Map(threads.map((thread) => [threadKeyOf(thread), thread] as const));
  const sessions = [
    ...[...(workspace?.threads ?? [])].filter((key) => !removed.has(key)),
    ...added.filter((key) => workspace?.threads.has(key) !== true),
  ];
  const rowByProject = new Map(
    rows.flatMap((row) => row.projects.map((project) => [listedId(project), row] as const)),
  );
  const projectById = new Map(projects.map((project) => [listedId(project), project] as const));
  const projectOf = (thread: EnvironmentThreadShell) => {
    const id = listedId({ environmentId: thread.environmentId, id: thread.projectId });
    const row = rowByProject.get(id);
    const project = projectById.get(id);
    if (row !== undefined) return { name: row.name, icon: <GroupIcon group={row.groups[0]} /> };
    if (project !== undefined && project.isScratch !== true) {
      return {
        name: project.title,
        icon: <ProjectFavicon project={project} className="size-4 shrink-0" />,
      };
    }
    return { name: gt`No project`, icon: <AwayProjectIcon name="–" /> };
  };
  const tickedProjects = new Set([
    ...tickedRows.flatMap((row) => row.projects.map(listedId)),
    ...(noProject ? projects.filter((project) => project.isScratch === true).map(listedId) : []),
  ]);

  const projectNames = [
    ...[...tickedRows, ...keptAway].map((row) => row.name),
    ...(noProject ? [gt`No project`] : []),
  ];
  const firstSession = sessions.flatMap((key) => threadByKey.get(key)?.title ?? [])[0];
  const suggestedName =
    projectNames.length > 0 ? projectNames.join(" + ") : (firstSession ?? "").slice(0, 200);
  const nameField = workspaceNameField(typedName ?? workspace?.name ?? null, suggestedName);
  const name = nameField.saved;

  const toggle = (row: ProjectRow<SidebarProjectSnapshot>) => {
    const ticked = !isTicked(row);
    setChanged((current) => {
      const next = new Map(current);
      for (const { projectKey } of row.groups) {
        next.delete(projectKey);
        next.set(projectKey, ticked);
      }
      return next;
    });
  };
  const addSession = (key: string) => {
    setAdded((current) => [...current.filter((other) => other !== key), key]);
    setRemoved((current) => new Set([...current].filter((other) => other !== key)));
  };
  const removeSession = (key: string) => {
    setAdded((current) => current.filter((other) => other !== key));
    setRemoved((current) => new Set([...current, key]));
  };
  const save = () => {
    if (name === "") return;
    const newSessions = sessions.filter((key) => workspace?.threads.has(key) !== true);
    if (newSessions.length > 0 && !checkRoom(newSessions.length, m)) return;
    if (workspace === null) {
      const id = createWorkspace({
        name,
        projects: [
          ...tickedRows.flatMap((row) =>
            workspaceProjectsOf(row.groups[0].displayName, row.projects, machineLabel),
          ),
          ...(noProject ? [NO_PROJECT_ENTRY] : []),
        ],
        threads: newSessions,
      });
      onClose();
      onCreated?.(id);
      return;
    }
    const changes = [
      ...(name === workspace.name ? [] : [{ kind: "name" as const, name }]),
      ...projectChanges(
        workspace,
        rows.map((row) => ({
          name: row.groups[0].displayName,
          projects: row.projects,
          away: row.away,
          ticked: isTicked(row),
        })),
        machineLabel,
      ),
      ...noProjectChanges(workspace, noProject),
      ...[...dropped].map((key) => ({ kind: "removeProject" as const, key })),
      ...addThreadChanges(workspace, newSessions),
      ...[...removed]
        .filter((key) => workspace.threads.has(key))
        .map((threadKey) => ({ kind: "removeThread" as const, threadKey })),
    ];
    if (changes.length > 0) editWorkspace(workspace.id, ...changes);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {workspace === null ? <T>New workspace</T> : <T>Edit workspace</T>}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              <T>Name</T>
              <Input
                autoFocus
                autoComplete="off"
                maxLength={200}
                placeholder={nameField.placeholder || gt`Tick projects, or type a name`}
                value={nameField.value}
                onChange={(event) => setTypedName(event.currentTarget.value)}
              />
            </label>
            <h3 className="mt-4 mb-1 text-sm font-medium">
              <T>Projects</T>
            </h3>
            <ul className="-mx-1.5">
              {rows.map((row) => (
                <ProjectRowView
                  key={row.groups[0].projectKey}
                  name={row.name}
                  icon={<GroupIcon group={row.groups[0]} />}
                  note={
                    row.difference === null ? undefined : (
                      <DifferenceNote difference={row.difference} machineLabel={machineLabel} />
                    )
                  }
                  checked={isTicked(row)}
                  onToggle={() => toggle(row)}
                />
              ))}
              {away.map((row) => (
                <ProjectRowView
                  key={row.keys[0]}
                  name={row.name}
                  icon={<AwayProjectIcon name={row.name} />}
                  note={
                    row.machine === null ? (
                      <T>not found any more</T>
                    ) : (
                      <T>
                        on <Var>{row.machine.label}</Var>, not connected
                      </T>
                    )
                  }
                  checked={keptAway.includes(row)}
                  // Nobody here can say what it is, so saving never takes it out.
                  {...(row.machine === null
                    ? {
                        onToggle: () =>
                          setDropped((current) => {
                            const isDropped = row.keys.some((key) => current.has(key));
                            const others = [...current].filter((key) => !row.keys.includes(key));
                            return new Set(isDropped ? others : [...others, ...row.keys]);
                          }),
                      }
                    : {})}
                />
              ))}
              <ProjectRowView
                name={gt`No project`}
                icon={
                  <MessageSquareDashedIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                }
                note={<T>every session without one</T>}
                checked={noProject}
                onToggle={() => setChangedNoProject(!noProject)}
              />
            </ul>
            <h3 className="mt-4 mb-1 text-sm font-medium">
              <T>Single sessions</T>
            </h3>
            {sessions.length === 0 ? null : (
              <ul className="-mx-1.5">
                {sessions.map((key) => {
                  const thread = threadByKey.get(key);
                  if (thread !== undefined) {
                    const project = projectOf(thread);
                    return (
                      <SessionRow
                        key={key}
                        title={thread.title}
                        icon={project.icon}
                        note={project.name}
                        onRemove={() => removeSession(key)}
                      />
                    );
                  }
                  const machine = parseScopedThreadKey(key)?.environmentId;
                  const isAway = machine === undefined || !loadedMachines.has(machine);
                  const label =
                    machine === undefined
                      ? undefined
                      : (machineLabel(machine) ??
                        workspace?.projects
                          .flatMap(({ copies }) => copies)
                          .find((copy) => copy.machine === machine)?.label);
                  return (
                    <SessionRow
                      key={key}
                      title={gt`Session`}
                      icon={<AwayProjectIcon name="–" />}
                      note={
                        !isAway ? (
                          <T>archived or deleted</T>
                        ) : label === undefined ? (
                          <T>on another computer, not connected</T>
                        ) : (
                          <T>
                            on <Var>{label}</Var>, not connected
                          </T>
                        )
                      }
                      isGray
                      // Like a project nobody here can see: which one it is cannot be told.
                      {...(isAway ? {} : { onRemove: () => removeSession(key) })}
                    />
                  );
                })}
              </ul>
            )}
            <div className="flex">
              <SessionPicker
                threads={threads}
                projectOf={projectOf}
                isIn={(thread) =>
                  sessions.includes(threadKeyOf(thread)) ||
                  tickedProjects.has(
                    listedId({ environmentId: thread.environmentId, id: thread.projectId }),
                  )
                }
                onPick={addSession}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={
                name === "" ||
                (!noProject && tickedRows.length + away.length + sessions.length === 0)
              }
            >
              {workspace === null ? (
                <T context="verb, create the workspace">Create</T>
              ) : (
                <T context="verb, save the workspace">Save</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function ProjectRowView({
  name,
  icon,
  note,
  checked,
  onToggle,
}: {
  readonly name: string;
  readonly icon: React.ReactNode;
  readonly note?: React.ReactNode;
  readonly checked: boolean;
  readonly onToggle?: () => void;
}) {
  return (
    <li>
      <label
        className={cn(
          "flex h-8 items-center gap-2.25 rounded-md px-1.5 text-sm pointer-coarse:h-11",
          onToggle === undefined ? "opacity-64" : "cursor-pointer hover:bg-accent",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {name}
          {note === undefined ? null : (
            <span className="text-xs text-muted-foreground"> · {note}</span>
          )}
        </span>
        <Checkbox
          checked={checked}
          disabled={onToggle === undefined}
          {...(onToggle === undefined ? {} : { onCheckedChange: onToggle })}
        />
      </label>
    </li>
  );
}

function SessionRow({
  title,
  icon,
  note,
  isGray = false,
  onRemove,
}: {
  readonly title: string;
  readonly icon: React.ReactNode;
  readonly note: React.ReactNode;
  readonly isGray?: boolean;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  return (
    <li className="flex h-8 items-center gap-2.25 rounded-md px-1.5 text-sm pointer-coarse:h-11">
      <span className={cn("flex min-w-0 flex-1 items-center gap-2.25", isGray && "opacity-64")}>
        {icon}
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {title}
          <span className="text-xs text-muted-foreground"> · {note}</span>
        </span>
      </span>
      {onRemove === undefined ? null : (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Take out ${{ title }}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

function GroupIcon({ group }: { readonly group: SidebarProjectSnapshot }) {
  return (
    <ProjectFavicon
      project={group}
      fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
      className="size-4 shrink-0"
    />
  );
}

function DifferenceNote({
  difference,
  machineLabel,
}: {
  readonly difference: Difference;
  readonly machineLabel: (machine: EnvironmentId) => string | undefined;
}) {
  switch (difference.kind) {
    case "noRepository":
      return <T>no repository</T>;
    case "folderOn":
      return (
        <T>
          <Var>{difference.text}</Var> on{" "}
          <Var>{machineLabel(difference.machine) ?? difference.machine}</Var>
        </T>
      );
    default:
      return difference.text;
  }
}

/** Two gray letters: this computer has no picture or color of a project it cannot see. */
export function AwayProjectIcon({ name }: { readonly name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted-foreground/20 text-3xs font-bold text-muted-foreground uppercase"
    >
      {name.slice(0, 2)}
    </span>
  );
}
