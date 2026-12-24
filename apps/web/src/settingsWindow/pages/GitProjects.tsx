import { part, plural, T, useGT } from "gt-react";

import { ProjectRepositoriesSettings } from "~/components/settings/ProjectRepositoriesSettings";
import { ThreadsSettingsPanel } from "~/components/settings/SettingsPanels";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { ProjectFavicon } from "~/components/ProjectFavicon";

import { ProjectDictionaryRow } from "~/components/settings/VoiceSettingsPanel";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { PlaceScope } from "../everywhere/EverywhereScope";
import { useSettingsWindowLocation } from "../location";
import { askMainWindow, openInMainWindow } from "../mainWindow";
import { OneMachine } from "../machineScope";
import { Panel, PanelContent, PanelRows } from "../PanelRows";
import { ActionsScreen } from "../projects/ActionsScreen";
import { ProjectScreen } from "../projects/ProjectScreen";
import { ToolsScreen } from "../projects/ToolsScreen";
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
  if (screen?.name === "repositories") return <RepositoriesScreen projectKey={screen.item} />;
  if (screen?.name === "tools" && screen.item !== undefined) {
    return <ToolsScreen projectKey={screen.item} />;
  }
  if (screen?.name === "actions") return <ActionsScreen item={screen.item} />;
  if (screen?.name === "words" && screen.item !== undefined) {
    return (
      <SubScreen
        title={gt`Dictionary`}
        parentTitle={groups.find((group) => group.projectKey === screen.item)?.displayName}
        help={gt`Names and terms spelled your way.`}
      >
        <PlaceScope place={{ kind: "project", group: screen.item }}>
          <PanelContent id="speech-project-dictionary">
            <ProjectDictionaryRow />
          </PanelContent>
        </PlaceScope>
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
              <ImportProjects />
            </>
          )}
        </OneMachine>
        <EverywhereRow id="ghq-clone-layout" />
      </Section>
    </Page>
  );
}

/** What the Welcome page brings in, for the machine picked above. */
function ImportProjects() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <Row
      id="import-projects"
      control={
        <ButtonControl
          onClick={() => void openInMainWindow(`/welcome#projects:${environment.environmentId}`)}
        >
          <T context="verb, opens a page">Open</T>
        </ButtonControl>
      }
    />
  );
}

function RepositoriesScreen({ projectKey }: { readonly projectKey: string | undefined }) {
  const gt = useGT();
  const groups = useSettingsProjectGroups().filter(
    (group) => projectKey === undefined || group.projectKey === projectKey,
  );
  return (
    <SubScreen
      title={gt`Repositories`}
      parentTitle={projectKey === undefined ? undefined : groups[0]?.displayName}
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
