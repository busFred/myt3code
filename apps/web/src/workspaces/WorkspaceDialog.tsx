import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { T, useGT, Var } from "gt-react";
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
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { createWorkspace, editWorkspace } from "./data";
import {
  entriesOfProjects,
  projectChanges,
  unreachableProjects,
  workspaceProjectsOf,
} from "./members";
import type { Workspace, WorkspaceId } from "./types";
import { useSidebarWorkspaceProjects } from "./useWorkspaceProjects";

/** Makes a workspace, or changes the name and projects of `workspace`. */
export function WorkspaceDialog({
  workspace,
  onClose,
  onCreated,
}: {
  readonly workspace: Workspace | null;
  readonly onClose: () => void;
  readonly onCreated?: (id: WorkspaceId) => void;
}) {
  const gt = useGT();
  const { groups, projects, loadedMachines, machineLabel } = useSidebarWorkspaceProjects();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        workspace === null
          ? []
          : groups
              .filter((group) => entriesOfProjects(workspace, group.memberProjects).length > 0)
              .map((group) => group.projectKey),
      ),
  );
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  // Empty follows the ticked projects.
  const [typedName, setTypedName] = useState(workspace?.name ?? "");
  // In the order they were ticked, which the name follows.
  const tickedGroups = [...ticked].flatMap(
    (key) => groups.find((group) => group.projectKey === key) ?? [],
  );
  const away = workspace === null ? [] : unreachableProjects(workspace, projects, loadedMachines);
  const suggestedName = [
    ...tickedGroups.map((group) => group.displayName),
    ...away.filter(({ project }) => !dropped.has(project.key)).map(({ project }) => project.name),
  ].join(" + ");
  const name = typedName.trim() || suggestedName;

  // Two projects of one name are told apart by their machines.
  const machinesNote = (group: SidebarProjectSnapshot) => {
    const isShared = groups.some(
      (other) => other !== group && other.displayName === group.displayName,
    );
    if (!isShared) return undefined;
    const machines = new Set(
      group.memberProjects.flatMap(({ environmentId }) => machineLabel(environmentId) ?? []),
    );
    return machines.size === 0 ? undefined : [...machines].join(", ");
  };

  const toggle = (group: SidebarProjectSnapshot) =>
    setTicked((current) => {
      const next = new Set(current);
      if (!next.delete(group.projectKey)) next.add(group.projectKey);
      return next;
    });
  const save = () => {
    if (name === "") return;
    if (workspace === null) {
      const id = createWorkspace({
        name,
        projects: tickedGroups.flatMap((group) =>
          workspaceProjectsOf(group.displayName, group.memberProjects, machineLabel),
        ),
      });
      onClose();
      onCreated?.(id);
      return;
    }
    const changes = [
      ...(name === workspace.name ? [] : [{ kind: "name" as const, name }]),
      ...projectChanges(
        workspace,
        groups.map((group) => ({
          name: group.displayName,
          projects: group.memberProjects,
          ticked: ticked.has(group.projectKey),
        })),
        machineLabel,
      ),
      ...[...dropped].map((key) => ({ kind: "removeProject" as const, key })),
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
                placeholder={gt`Tick projects, or type a name`}
                value={typedName === "" ? suggestedName : typedName}
                onChange={(event) => setTypedName(event.currentTarget.value)}
              />
            </label>
            <h3 className="mt-4 mb-1 text-sm font-medium">
              <T>Projects</T>
            </h3>
            <ul className="-mx-1.5 max-h-80 overflow-y-auto">
              {groups.map((group) => (
                <ProjectRow
                  key={group.projectKey}
                  name={group.displayName}
                  icon={
                    <ProjectFavicon
                      project={group}
                      fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                      className="size-4 shrink-0"
                    />
                  }
                  note={machinesNote(group)}
                  checked={ticked.has(group.projectKey)}
                  onToggle={() => toggle(group)}
                />
              ))}
              {away.map(({ project, machine }) => (
                <ProjectRow
                  key={project.key}
                  name={project.name}
                  icon={<AwayProjectIcon name={project.name} />}
                  note={
                    machine === null ? (
                      <T>not found any more</T>
                    ) : (
                      <T>
                        on <Var>{machine.label}</Var>, not connected
                      </T>
                    )
                  }
                  checked={!dropped.has(project.key)}
                  // Nobody here can say what it is, so saving never takes it out.
                  {...(machine === null
                    ? {
                        onToggle: () =>
                          setDropped((current) => {
                            const next = new Set(current);
                            if (!next.delete(project.key)) next.add(project.key);
                            return next;
                          }),
                      }
                    : {})}
                />
              ))}
            </ul>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={name === "" || (tickedGroups.length === 0 && away.length === 0)}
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

function ProjectRow({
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
