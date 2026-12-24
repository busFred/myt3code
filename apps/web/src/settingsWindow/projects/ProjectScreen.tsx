import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";
import { part, plural, T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { openAddProjectToMachine } from "~/components/AddProjectToMachineDialog";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { ProjectFaviconPickerDialog } from "~/components/settings/ProjectFaviconPickerDialog";
import { ProjectSettingsPanel, type ProjectView } from "~/components/settings/ProjectSettingsPanel";
import {
  defaultProjectIcon,
  hasDefaultProjectIcon,
} from "~/components/settings/ProjectSettingsPanel.logic";
import { ProjectWorktreeLayoutSettings } from "~/components/settings/ProjectWorktreeLayoutSettings";
import { ProjectSourceControlAccountRow } from "~/components/settings/SourceControlAccountSettings";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { persistClientSettingsPatch, useClientSettings } from "~/hooks/useSettings";
import {
  type SidebarProjectGroupMember,
  withProjectGroupingOverride,
} from "~/sidebarProjectGrouping";
import { useProject } from "~/state/entities";

import { PlaceScope } from "../everywhere/EverywhereScope";
import { OwnSettings } from "../everywhere/OwnSettings";
import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { ButtonControl, SelectControl, SwitchControl, TextControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

const ProjectIconPickerDialog = lazy(() =>
  import("~/components/settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

export function ProjectScreen({ projectKey }: { readonly projectKey: string }) {
  const gt = useGT();
  const group = useSettingsProjectGroups().find((entry) => entry.projectKey === projectKey);
  const machines = new Set(group?.memberProjects.map(({ environmentId }) => environmentId)).size;
  const keys = new Set(
    group?.memberProjects.map((copy) => everywhereProjectKey({ ...copy, projectId: copy.id })),
  );
  return (
    <SubScreen
      title={group?.displayName ?? gt`Project`}
      help={
        group === undefined
          ? gt`This project is gone.`
          : gt`${plural(
              { count: machines },
              {
                one: part`${{ count: machines }} machine`,
                other: part`${{ count: machines }} machines`,
              },
            )}`
      }
    >
      {group === undefined ? null : (
        <>
          <ProjectSettingsPanel projectKey={projectKey} View={ProjectRows} />
          {[...keys].map((key) => (
            <OwnSettings key={key} scope={{ kind: "project", key }} />
          ))}
        </>
      )}
    </SubScreen>
  );
}

function ProjectRows(view: ProjectView) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { group, canEdit, rename, organize, remove } = view;
  return (
    <>
      <Section title={<T>Project</T>}>
        <Row
          name={gt`Name`}
          control={
            <TextControl
              value={group.displayName}
              disabled={!canEdit}
              dir="auto"
              onCommit={(name) => {
                if (name.trim() !== "" && name.trim() !== group.displayName) rename(name.trim());
              }}
            />
          }
        />
        <IconRow {...view} />
        {organize ? (
          <Row
            name={gt`Keep on top`}
            help={gt`Comes first when you pick a project.`}
            control={
              <SwitchControl checked={group.pinned} onChange={(pinned) => organize({ pinned })} />
            }
          />
        ) : null}
      </Section>
      <Folders {...view} />
      <Section title={<T>In this project</T>}>
        <PlaceScope place={{ kind: "project", group: group.projectKey }}>
          <ActionsRow projectKey={group.projectKey} />
        </PlaceScope>
        <Row
          name={gt`Repositories`}
          help={gt`Everything an agent may see as part of this project.`}
          control={
            <ButtonControl onClick={() => openScreen("repositories", group.projectKey)}>
              <T>Manage</T>
            </ButtonControl>
          }
        />
        <Row
          name={gt`Tools`}
          help={gt`MCP servers agents get in this project.`}
          control={
            <ButtonControl onClick={() => openScreen("tools", group.projectKey)}>
              <T>Manage</T>
            </ButtonControl>
          }
        />
        <Panel>
          {group.memberProjects.map(({ environmentId, id, environmentLabel }) => (
            <ProjectSourceControlAccountRow
              key={`${environmentId}:${id}`}
              environmentId={environmentId}
              projectId={id}
              environmentLabel={group.memberProjects.length > 1 ? environmentLabel : null}
            />
          ))}
        </Panel>
        <Row
          name={gt`Dictionary`}
          help={gt`Words for dictation.`}
          control={
            <ButtonControl onClick={() => openScreen("words", group.projectKey)}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
      </Section>
      <Panel>
        <ProjectWorktreeLayoutSettings members={group.memberProjects} />
      </Panel>
      <Section title={<T>Put away</T>}>
        {organize ? (
          <Row
            name={group.archived ? gt`Hidden` : gt`Hide it`}
            help={gt`Sessions and files stay.`}
            control={
              <ButtonControl onClick={() => organize({ archived: !group.archived })}>
                {group.archived ? <T>Show again</T> : <T context="verb, hides a project">Hide</T>}
              </ButtonControl>
            }
          />
        ) : null}
        <Row
          name={gt`Delete it from T3 Code`}
          help={gt`Also deletes its sessions. Your files stay.`}
          control={
            <ButtonControl
              variant="destructive-outline"
              disabled={!canEdit}
              onClick={() => remove(group.memberProjects)}
            >
              <T>Delete</T>
            </ButtonControl>
          }
        />
      </Section>
    </>
  );
}

function ActionsRow({ projectKey }: { readonly projectKey: string }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  return (
    <Row
      name={gt`Actions`}
      help={gt`Commands such as test or build, one click away.`}
      control={
        <ButtonControl onClick={() => openScreen("actions", `project:${projectKey}`)}>
          <T context="verb, opens an editor">Edit</T>
        </ButtonControl>
      }
    />
  );
}

function IconRow({ group, canEdit, filesOf, pickOutside, setIcon }: ProjectView) {
  const gt = useGT();
  const [picking, setPicking] = useState<"icon" | "image" | null>(null);
  const icon = group.projectIcon ?? null;
  const automatic = group.memberProjects.every(hasDefaultProjectIcon);
  return (
    <>
      <Row
        name={gt`Icon`}
        control={
          <>
            <ProjectFavicon project={group} className="size-5" />
            <SelectControl
              value={automatic ? "automatic" : icon === null ? "image" : "icon"}
              options={[
                { value: "automatic", label: gt`Automatic` },
                { value: "icon", label: gt`Pick an icon` },
                { value: "image", label: gt`Use an image` },
              ]}
              disabled={!canEdit || setIcon === undefined}
              onChange={(choice) => {
                if (choice === "automatic") setIcon?.(defaultProjectIcon);
                else setPicking(choice);
              }}
            />
            {automatic ? null : (
              <ButtonControl
                disabled={!canEdit || setIcon === undefined}
                onClick={() => setPicking(icon === null ? "image" : "icon")}
              >
                <T>Change</T>
              </ButtonControl>
            )}
          </>
        }
      />
      <ProjectFaviconPickerDialog
        key={`${filesOf.environmentId}:${filesOf.workspaceRoot}:${picking}`}
        cwd={filesOf.workspaceRoot}
        environmentId={filesOf.environmentId}
        open={picking === "image"}
        onOpenChange={(open) => setPicking(open ? "image" : null)}
        {...(pickOutside ? { onPickExternal: pickOutside } : {})}
        onSelect={(path) => setIcon?.({ faviconPath: path, projectIcon: null })}
        projectName={group.displayName}
      />
      {picking === "icon" ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={icon}
            projectName={group.title}
            open
            onOpenChange={(open) => setPicking(open ? "icon" : null)}
            onSelect={(projectIcon) => setIcon?.({ faviconPath: null, projectIcon })}
          />
        </Suspense>
      ) : null}
    </>
  );
}

function Folders({ group, canEdit, remove }: ProjectView) {
  const gt = useGT();
  const overrides = useClientSettings((settings) => settings.sidebarProjectGroupingOverrides);
  const [first] = group.memberProjects;
  const project = useProject(
    first === undefined ? null : scopeProjectRef(first.environmentId, first.id),
  );
  const targets = useAddProjectTargets(
    project,
    group.memberProjects.map(({ environmentId }) => ({ environmentId })),
  );
  const several = group.memberProjects.length > 1;
  const setApart = (copy: SidebarProjectGroupMember, apart: boolean) =>
    void persistClientSettingsPatch({
      sidebarProjectGroupingOverrides: withProjectGroupingOverride(
        overrides,
        derivePhysicalProjectKey(copy),
        apart ? "separate" : "inherit",
      ),
    });
  return (
    <Section title={<T>Folders</T>}>
      {group.memberProjects.map((copy) => {
        const apart = overrides[derivePhysicalProjectKey(copy)] === "separate";
        return (
          <div key={copy.physicalProjectKey}>
            <Row
              name={copy.environmentLabel ?? gt`A machine`}
              help={copy.workspaceRoot}
              control={
                several ? (
                  <ButtonControl disabled={!canEdit} onClick={() => remove([copy])}>
                    <T context="verb, takes a folder out of a project">Remove</T>
                  </ButtonControl>
                ) : null
              }
            />
            {several || apart ? (
              <Row
                name={gt`Show as its own project`}
                indent
                control={
                  <SwitchControl checked={apart} onChange={(next) => setApart(copy, next)} />
                }
              />
            ) : null}
          </div>
        );
      })}
      {first !== undefined && targets.length > 0 ? (
        <Row
          name={gt`On another machine`}
          help={gt`Clones it there.`}
          control={
            <ButtonControl
              onClick={() =>
                openAddProjectToMachine({
                  projectRef: scopeProjectRef(first.environmentId, first.id),
                  targetEnvironmentId: null,
                })
              }
            >
              <T>Add</T>
            </ButtonControl>
          }
        />
      ) : null}
    </Section>
  );
}
