import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";
import { part, plural, T, useGT } from "gt-react";

import { ProjectActionsSettings } from "~/components/settings/ProjectActionsSettings";
import { ProjectRepositoriesSettings } from "~/components/settings/ProjectRepositoriesSettings";
import { ProjectSettingsPanel } from "~/components/settings/ProjectSettingsPanel";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { ThreadsSettingsPanel } from "~/components/settings/SettingsPanels";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { ProjectFavicon } from "~/components/ProjectFavicon";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { OwnSettings } from "../everywhere/OwnSettings";
import { useSettingsWindowLocation } from "../location";
import { askMainWindow, openInMainWindow } from "../mainWindow";
import { OneMachine } from "../machineScope";
import { Panel, PanelRows } from "../PanelRows";
import { AddButton } from "../ui/AddButton";
import { ButtonControl } from "../ui/controls";
import { ListRow } from "../ui/ListRow";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function GitProjects() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const groups = useSettingsProjectGroups();
  if (screen?.name === "project" && screen.item !== undefined) {
    return <ProjectScreen projectKey={screen.item} />;
  }
  if (screen?.name === "repositories") return <RepositoriesScreen />;
  if (screen?.name === "actions") {
    return (
      <SubScreen
        title={gt`Project actions`}
        help={gt`Commands you can start with one click, in every project. A project's own are on its screen.`}
      >
        <Panel untitled>
          <ProjectActionsSettings />
        </Panel>
      </SubScreen>
    );
  }
  return (
    <Page
      id="git-projects"
      action={
        <AddButton
          label={gt`Add a project`}
          onClick={() =>
            void askMainWindow({ kind: "add-project" }).then((asked) => {
              if (!asked) void openInMainWindow("/");
            })
          }
        />
      }
    >
      <Section id="projects-list">
        {groups.map((group) => {
          const machines = new Set(group.memberProjects.map(({ environmentId }) => environmentId));
          return (
            <ListRow
              key={group.projectKey}
              name={group.displayName}
              icon={<ProjectFavicon project={group} className="size-4.5" />}
              detail={gt`${plural(
                { count: machines.size },
                {
                  one: part`${{ count: machines.size }} machine`,
                  other: part`${{ count: machines.size }} machines`,
                },
              )}`}
              onOpen={() => openScreen("project", group.projectKey)}
            />
          );
        })}
        {groups.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            <T>No projects yet.</T>
          </p>
        ) : null}
        <Row
          id="project-repositories"
          control={
            <ButtonControl
              disabled={groups.length === 0}
              onClick={() => openScreen("repositories")}
            >
              <T>Manage</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="projects-actions">
        <Row
          id="project-actions"
          control={
            <ButtonControl onClick={() => openScreen("actions")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="projects-adding">
        <OneMachine>
          {(picker) => (
            <>
              {picker}
              <PanelRows ids={["add-project-starts-in"]}>
                <ThreadsSettingsPanel />
              </PanelRows>
            </>
          )}
        </OneMachine>
        <EverywhereRow id="ghq-clone-layout" />
      </Section>
    </Page>
  );
}

function ProjectScreen({ projectKey }: { readonly projectKey: string }) {
  const gt = useGT();
  const group = useSettingsProjectGroups().find((entry) => entry.projectKey === projectKey);
  const [first] = group?.memberProjects ?? [];
  return (
    <SubScreen title={group?.displayName ?? gt`Project`}>
      <SettingsScopeProvider
        key={projectKey}
        search={{ project: projectKey }}
        onChange={() => undefined}
      >
        <Panel>
          <ProjectSettingsPanel projectKey={projectKey} />
        </Panel>
      </SettingsScopeProvider>
      {first ? (
        <OwnSettings
          scope={{
            kind: "project",
            key: everywhereProjectKey({ ...first, projectId: first.id }),
          }}
        />
      ) : null}
    </SubScreen>
  );
}

function RepositoriesScreen() {
  const gt = useGT();
  const groups = useSettingsProjectGroups();
  return (
    <SubScreen
      title={gt`Repositories`}
      help={gt`Everything an agent may see as part of a project.`}
    >
      {groups.map((group) => (
        <Section key={group.projectKey} title={group.displayName}>
          <Panel untitled>
            <ProjectRepositoriesSettings members={group.memberProjects} />
          </Panel>
        </Section>
      ))}
    </SubScreen>
  );
}
