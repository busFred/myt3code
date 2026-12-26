import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironmentQuery } from "~/state/query";

import { AgentFilesBrowser } from "../agentFiles/AgentFilesBrowser";
import { Listed, MachineFiles } from "../agentFiles/AgentFilesPage";
import { instructionSections } from "../agentFiles/agentFilesTree.logic";
import { useAgentFileTabs } from "../agentFiles/useAgentFileTabs";
import { useCanWriteAgentFiles } from "../agentFiles/useAgentFilesMachine";
import { Page } from "../ui/Page";

export default function AgentsInstructions() {
  return (
    <Page id="agents-instructions">
      <MachineFiles>
        {(environmentId) => <Files key={environmentId} environmentId={environmentId} />}
      </MachineFiles>
    </Page>
  );
}

function Files({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(
    agentFilesEnvironment.instructions({ environmentId, input: {} }),
  );
  const tabs = useAgentFileTabs("agents-instructions", environmentId);
  const canWrite = useCanWriteAgentFiles(environmentId);
  return (
    <Listed query={query}>
      {(files) => (
        <AgentFilesBrowser
          sections={instructionSections(files)}
          tabs={tabs}
          canWrite={canWrite}
          onSaved={(isNew) => {
            if (isNew) query.refresh();
          }}
        />
      )}
    </Listed>
  );
}
