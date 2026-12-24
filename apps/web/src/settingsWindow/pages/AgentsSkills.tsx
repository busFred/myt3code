import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";

import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { AgentFilesBrowser } from "../agentFiles/AgentFilesBrowser";
import { Listed, MachineFiles } from "../agentFiles/AgentFilesPage";
import { skillSections } from "../agentFiles/agentFilesTree.logic";
import { SkillScreen, type SkillScreenName } from "../agentFiles/SkillScreens";
import { useAgentFileTabs } from "../agentFiles/useAgentFileTabs";
import { useAgentFilesMachine, useCanWriteAgentFiles } from "../agentFiles/useAgentFilesMachine";
import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";

const isScreen = (name: string | undefined): name is SkillScreenName =>
  name === "create" || name === "import" || name === "link";

export default function AgentsSkills() {
  const { screen } = useSettingsWindowLocation();
  const { machine, status } = useAgentFilesMachine();
  if (isScreen(screen?.name) && machine !== undefined && status === "ready") {
    return <SkillScreen name={screen.name} environmentId={machine.environmentId} />;
  }
  return (
    <Page id="agents-skills">
      <MachineFiles>
        {(environmentId) => <Files key={environmentId} environmentId={environmentId} />}
      </MachineFiles>
    </Page>
  );
}

function Files({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { openScreen } = useSettingsWindowLocation();
  const query = useEnvironmentQuery(agentFilesEnvironment.skills({ environmentId, input: {} }));
  const tabs = useAgentFileTabs("agents-skills", environmentId);
  const canWrite = useCanWriteAgentFiles(environmentId);
  const unlink = useAtomCommand(agentFilesEnvironment.unlinkRepository);
  return (
    <>
      {canWrite ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonControl onClick={() => openScreen("create" satisfies SkillScreenName)}>
            <T context="verb, create a skill">Create</T>
          </ButtonControl>
          <ButtonControl onClick={() => openScreen("import" satisfies SkillScreenName)}>
            <T>Import folder</T>
          </ButtonControl>
          <ButtonControl onClick={() => openScreen("link" satisfies SkillScreenName)}>
            <T>Link repo</T>
          </ButtonControl>
        </div>
      ) : null}
      <Listed query={query}>
        {(files) => (
          <AgentFilesBrowser
            sections={skillSections(files)}
            tabs={tabs}
            canWrite={canWrite}
            onSaved={query.refresh}
            onUnlink={(folder) =>
              void unlink({ environmentId, input: { folder } }).then(query.refresh)
            }
          />
        )}
      </Listed>
    </>
  );
}
