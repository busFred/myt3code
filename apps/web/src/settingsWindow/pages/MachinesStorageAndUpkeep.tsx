import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { DatabaseStorageNotice } from "~/components/settings/DatabaseStorageNotice";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { formatBytes } from "~/lib/formatBytes";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function MachinesStorageAndUpkeep() {
  return (
    <Page id="machines-storage">
      <Section id="storage-power">
        <EverywhereRow id="keep-awake-while-agents-work" />
        <EverywhereRow id="background-activity" />
      </Section>
      <Section id="storage-space">
        <EverywhereRow id="storage-artifacts" />
        <CleanUpNow />
      </Section>
      <DatabaseSpace />
    </Page>
  );
}

/** Only while a machine's database holds at least 1 GiB that history cleanup freed. */
function DatabaseSpace() {
  const { environments } = useEnvironments();
  return (
    <Panel>
      <DatabaseStorageNotice
        environments={environments.filter(
          ({ connection, serverConfig }) =>
            connection.phase === "connected" &&
            serverConfig?.environment.capabilities.databaseStorage === true,
        )}
      />
    </Panel>
  );
}

function CleanUpNow() {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
  );
  const allowed = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const machines = supported.filter(({ environmentId }) => allowed.has(environmentId));
  const [busy, setBusy] = useState(false);
  const [freed, setFreed] = useState<number | null>(null);
  const run = async () => {
    setBusy(true);
    const reports = await Promise.all(
      machines.map(async ({ environmentId, label }) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.runStorageCleanup,
          { environmentId, input: {} },
          { reportFailure: false },
        );
        const failure =
          result._tag === "Success"
            ? result.value.entries.find((entry) => entry.outcome === "failed")?.reason
            : isAtomCommandInterrupted(result)
              ? undefined
              : (thrownErrorMessage(squashAtomCommandFailure(result), m) ??
                gt`Something went wrong.`);
        if (failure !== undefined) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not clean up everything on ${{ machine: label }}`,
              description: failure,
            }),
          );
        }
        return result._tag === "Success" ? result.value.bytesFreed : 0;
      }),
    ).finally(() => setBusy(false));
    setFreed(reports.reduce((sum, bytes) => sum + bytes, 0));
  };
  return (
    <Row
      id="storage-delete-now"
      help={freed === null ? undefined : gt`${{ size: formatBytes(freed) }} freed.`}
      control={
        <ButtonControl disabled={busy || machines.length === 0} onClick={() => void run()}>
          {busy ? gt`Cleaning up…` : <T>Clean up</T>}
        </ButtonControl>
      }
    />
  );
}
