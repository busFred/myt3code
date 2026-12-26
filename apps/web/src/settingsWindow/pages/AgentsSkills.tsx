import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, T, useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { AgentFilesBrowser } from "../agentFiles/AgentFilesBrowser";
import { Listed, MachineFiles } from "../agentFiles/AgentFilesPage";
import { type Removal, skillSections } from "../agentFiles/agentFilesTree.logic";
import { CheckSendScreen } from "../agentFiles/send/CheckSendScreen";
import {
  CHECK_SCREEN,
  repositoryToSend,
  SendRow,
  SENT_SCREEN,
  useUnsent,
} from "../agentFiles/send/SendRow";
import { SentScreen } from "../agentFiles/send/SentScreen";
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
  // What was sent goes on without the machine it was sent from.
  if (screen?.name === SENT_SCREEN) return <SentScreen marketplace={screen.item ?? ""} />;
  if (screen?.name === CHECK_SCREEN && machine !== undefined && status === "ready") {
    return <CheckSendScreen environmentId={machine.environmentId} folder={screen.item ?? ""} />;
  }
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
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const query = useEnvironmentQuery(agentFilesEnvironment.skills({ environmentId, input: {} }));
  const tabs = useAgentFileTabs("agents-skills", environmentId);
  const canWrite = useCanWriteAgentFiles(environmentId);
  const repository = repositoryToSend(query.data?.repositories ?? [], tabs.current);
  const unsent = useUnsent(environmentId, repository);
  const unlink = useAtomCommand(agentFilesEnvironment.unlinkRepository);
  const remove = useAtomCommand(agentFilesEnvironment.remove, { reportFailure: false });
  const onRemove = async (removal: Removal) => {
    const { name, path, kind } = removal;
    const question =
      kind === "link"
        ? gt`Delete the link ${{ name }}? What it leads to stays.`
        : kind === "skill"
          ? gt`Delete the skill ${{ name }}? It is gone for good, not in the trash.`
          : kind === "folder"
            ? gt`Delete the folder ${{ name }}? It is gone for good, not in the trash.`
            : gt`Delete ${{ name }}? It is gone for good, not in the trash.`;
    const sure = await (requestConfirmDialog(question, { variant: "destructive" }) ??
      Promise.resolve(false));
    if (!sure) return;
    const result = await remove({ environmentId, input: { path } });
    if (result._tag === "Success") tabs.closeBelow(path);
    else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not delete ${{ name }}`,
        description: atomCommandFailureMessage(result, await getMessages()),
      });
    }
    query.refresh();
  };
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
            onSaved={(isNew) => {
              if (isNew) query.refresh();
              unsent.refresh();
            }}
            beside={<SendRow repository={repository} unsent={unsent.data} />}
            onRemove={(removal) => void onRemove(removal)}
            onUnlink={(folder) =>
              void unlink({ environmentId, input: { folder } }).then(query.refresh)
            }
          />
        )}
      </Listed>
    </>
  );
}
