import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SkillRepository, SkillUnsent } from "@t3tools/contracts/agentFiles";
import { T, useGT, useMessages, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { everywhereMachinesAtom } from "../../everywhere/everywhereStore";
import { useSettingsWindowLocation } from "../../location";
import { nameList } from "../../machines/MachineListSection";
import { findSend, isOpen, openSendsStore, type OpenSend, waitingMachines } from "./openSends";

/** Its item is the repository's folder. */
export const CHECK_SCREEN = "send";
/** Its item is the marketplace. */
export const SENT_SCREEN = "sent";

/** The linked repository the open file is in, or else the first one. */
export function repositoryToSend(
  repositories: ReadonlyArray<SkillRepository>,
  openFile: string | null,
): SkillRepository | undefined {
  const linked = repositories.filter((repository) => repository.linked);
  const isOpenIn = ({ path }: SkillRepository) =>
    openFile?.startsWith(path) === true && /^[\\/]/.test(openFile.slice(path.length));
  return linked.find(isOpenIn) ?? linked[0];
}

/**
 * What `repository` still has to send, from a machine of the user's own. It is counted when the page
 * opens and after a save, never on a timer.
 */
export function useUnsent(environmentId: EnvironmentId, repository: SkillRepository | undefined) {
  const machine = useEnvironment(environmentId);
  const isMine = useAtomValue(everywhereMachinesAtom, (machines) =>
    machines.some(({ id }) => id === environmentId),
  );
  const isAllowed = useAtomValue(agentFilesEnvironment.send.permissionAtom(environmentId));
  const canSend =
    isMine && isAllowed && machine?.serverConfig?.environment.capabilities.skillSend === true;
  return useEnvironmentQuery(
    canSend && repository !== undefined
      ? agentFilesEnvironment.unsent({ environmentId, input: { folder: repository.path } })
      : null,
  );
}

/** Beside Save: what is not sent yet, and what a send still waits for. */
export function SendRow({
  repository,
  unsent,
}: {
  readonly repository: SkillRepository | undefined;
  readonly unsent: SkillUnsent | null;
}) {
  const { openScreen } = useSettingsWindowLocation();
  const sends = useAtomValue(openSendsStore.atom);
  const send = repository && findSend(sends, repository.name);
  return (
    <SendRowView
      unsent={unsent}
      send={send !== undefined && isOpen(send) ? send : undefined}
      onSend={() => repository && openScreen(CHECK_SCREEN, repository.path)}
      onShow={() => send && openScreen(SENT_SCREEN, send.marketplace)}
    />
  );
}

function SendRowView({
  unsent,
  send,
  onSend,
  onShow,
}: {
  readonly unsent: SkillUnsent | null;
  readonly send: OpenSend | undefined;
  readonly onSend: () => void;
  readonly onShow: () => void;
}) {
  const m = useMessages();
  const text = useUnsentText(unsent);
  if (text === null && send === undefined && unsent?.isSending !== true) return null;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {send === undefined ? (
        unsent?.isSending ? (
          <T>Sending…</T>
        ) : null
      ) : (
        <button
          type="button"
          className="min-w-0 cursor-pointer truncate rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
          onClick={onShow}
        >
          {send.phase === "sending" ? (
            <T>Sending…</T>
          ) : (
            <T>
              Waiting for{" "}
              <Var>
                {nameList(
                  waitingMachines(send).map(({ label }) => label),
                  m,
                )}
              </Var>
            </T>
          )}
        </button>
      )}
      {text === null ? null : (
        <span className="flex items-center gap-2">
          <span>{text}</span>
          <Button
            size="sm"
            variant={unsent !== null && unsent.editedHere > 0 ? "default" : "outline"}
            onClick={onSend}
          >
            <T context="verb, send the changed skills">Send to agents</T>
          </Button>
        </span>
      )}
    </div>
  );
}

function useUnsentText(unsent: SkillUnsent | null): string | null {
  const gt = useGT();
  if (unsent === null || !unsent.canSend) return null;
  const { editedHere, editedElsewhere, commits } = unsent;
  if (editedHere > 0) {
    return editedHere === 1
      ? gt`1 file not sent yet`
      : gt`${{ count: editedHere }} files not sent yet`;
  }
  if (commits > 0) {
    return commits === 1
      ? gt`1 commit not sent yet`
      : gt`${{ count: commits }} commits not sent yet`;
  }
  if (editedElsewhere > 0) {
    return editedElsewhere === 1
      ? gt`1 file changed outside T3 Code`
      : gt`${{ count: editedElsewhere }} files changed outside T3 Code`;
  }
  return null;
}
