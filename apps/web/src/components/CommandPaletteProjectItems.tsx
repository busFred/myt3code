import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { projectSearchPathTerm } from "@t3tools/shared/paletteSearch";
import { mSource, useGT } from "gt-react";
import { Fragment } from "react";
import { textDirection } from "~/textDirection";
import { ChevronRightIcon } from "lucide-react";
import type { MessageResolver } from "../i18n/messages";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  buildCommandPaletteProjectMetadata,
  buildProjectActionItems,
  type CommandPaletteItemPin,
  type CommandPaletteProject,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  enumerateCommandPaletteItems,
} from "./CommandPalette.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectFavicon } from "./ProjectFavicon";
import { COMMAND_PALETTE_META_ICON_CLASS, CommandPaletteMetaDot } from "./ThreadCommandSubtitle";
import type { ProjectMachine } from "../workspaces/useProjectMachines";

export interface CommandPaletteProjectLocation {
  readonly kind: "local" | "remote";
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

interface ProjectItemsInput {
  readonly projects: ReadonlyArray<CommandPaletteProject>;
  readonly projectGroupByTargetKey: ReadonlyMap<string, SidebarProjectSnapshot>;
  readonly locationByEnvironmentId: ReadonlyMap<EnvironmentId, CommandPaletteProjectLocation>;
  readonly runProject: (project: CommandPaletteProject) => Promise<void>;
  readonly pin?: (project: CommandPaletteProject) => CommandPaletteItemPin | null;
}

/** A grouped project shows a nested checkout's icon when its own has none, as the sidebar does. */
function projectFaviconIcon(input: ProjectItemsInput) {
  return (project: CommandPaletteProject) => (
    <ProjectFavicon
      project={project}
      fallbackProjects={groupIconFallbacks(
        input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)
          ?.memberProjects ?? [],
        project,
      )}
      className={ITEM_ICON_CLASS}
    />
  );
}

/** Projects as root search results; a grouped project matches on every member. */
export function buildProjectSearchItems(
  input: ProjectItemsInput,
  resolve: MessageResolver = mSource,
) {
  const membersOf = (project: CommandPaletteProject) =>
    input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)?.memberProjects ?? [
      project,
    ];
  return buildProjectActionItems({
    projects: input.projects,
    valuePrefix: "project",
    searchTerms: (project) =>
      buildCommandPaletteProjectMetadata(
        {
          projects: membersOf(project),
          locationByEnvironmentId: input.locationByEnvironmentId,
        },
        resolve,
      ).searchTerms,
    renderDescription: (project) => {
      const members = membersOf(project);
      const metadata = buildCommandPaletteProjectMetadata(
        {
          projects: members,
          locationByEnvironmentId: input.locationByEnvironmentId,
        },
        resolve,
      );
      return members.length > 1 ? (
        <span className="truncate">
          {metadata.environmentLabels.map((label, index) => (
            <Fragment key={label}>
              {index > 0 ? " · " : null}
              <bdi dir={textDirection(label)}>{label}</bdi>
            </Fragment>
          ))}
        </span>
      ) : (
        <ProjectLocationDescription
          location={input.locationByEnvironmentId.get(project.environmentId)}
          workspaceRoot={project.workspaceRoot}
        />
      );
    },
    icon: projectFaviconIcon(input),
    runProject: input.runProject,
    ...(input.pin ? { pin: input.pin } : {}),
  });
}

/** Projects as targets of the "New thread in..." submenu: the machine is asked for next. */
export function buildNewThreadInProjectItems(
  input: ProjectItemsInput & {
    readonly machineCountOf: (project: CommandPaletteProject) => number;
  },
) {
  return buildProjectActionItems({
    projects: input.projects,
    valuePrefix: "new-thread-in",
    searchTerms: (project) => {
      const group = input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
      return (group?.memberProjects ?? [project]).flatMap((member) => {
        const pathTerm = projectSearchPathTerm(member.workspaceRoot);
        const label = input.locationByEnvironmentId.get(member.environmentId)?.label;
        return [member.title, ...(pathTerm ? [pathTerm] : []), ...(label ? [label] : [])];
      });
    },
    renderDescription: () => null,
    icon: projectFaviconIcon(input),
    runProject: input.runProject,
    ...(input.pin ? { pin: input.pin } : {}),
  }).map((item, index) => {
    const count = input.machineCountOf(input.projects[index]!);
    return count < 2
      ? item
      : {
          ...item,
          keepOpen: true,
          titleTrailingContent: <MachineCount count={count} />,
        };
  });
}

function MachineCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
      {gt`${{ count }} machines`}
      <ChevronRightIcon aria-hidden className="size-3.5" />
    </span>
  );
}

/** The second step of "New thread in...": where the project's thread should run. */
export function buildProjectMachineItems(input: {
  readonly machines: ReadonlyArray<ProjectMachine>;
  readonly notConnected: string;
  readonly run: (project: ProjectMachine["project"]) => Promise<void>;
}): CommandPaletteActionItem[] {
  const items = input.machines.map(
    ({ project, label, kind, folder, connected }): CommandPaletteActionItem => ({
      kind: "action",
      value: `new-thread-on:${project.environmentId}:${project.id}`,
      searchTerms: [label, folder],
      title: label,
      description: folder,
      descriptionBelow: false,
      icon: <EnvironmentMachineIcon aria-hidden kind={kind} className={ITEM_ICON_CLASS} />,
      ...(connected
        ? {}
        : {
            disabled: true,
            titleTrailingContent: (
              <span className="shrink-0 text-xs text-muted-foreground">{input.notConnected}</span>
            ),
          }),
      run: () => input.run(project),
    }),
  );
  const numbered = new Map(
    enumerateCommandPaletteItems(items.filter((item) => !item.disabled)).map((item) => [
      item.value,
      item,
    ]),
  );
  return items.map((item) => numbered.get(item.value) ?? item);
}

function ProjectLocationDescription(props: {
  readonly location: CommandPaletteProjectLocation | undefined;
  readonly workspaceRoot: string;
}) {
  const gt = useGT();
  const location: CommandPaletteProjectLocation = props.location ?? {
    kind: "remote",
    label: gt({ context: "machine location" })`Remote`,
    machine: "server",
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="inline-flex min-w-0 items-center gap-1">
        {location.kind === "remote" ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={location.machine}
            className={COMMAND_PALETTE_META_ICON_CLASS}
          />
        ) : null}
        <span className="truncate" dir={textDirection(location.label)}>
          {location.label}
        </span>
      </span>
      <CommandPaletteMetaDot />
      <span dir="ltr" className="min-w-0 flex-1 truncate">
        {props.workspaceRoot}
      </span>
    </span>
  );
}
