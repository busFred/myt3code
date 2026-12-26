import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { DatabaseStorageNotice } from "~/components/settings/DatabaseStorageNotice";
import { CleanupResults, storageCleanupReportsAtom } from "~/components/settings/StorageSettings";
import { InlineButton } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatBytes } from "~/lib/formatBytes";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { SwitchRow } from "../rows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function MachinesStorageAndUpkeep() {
  const { screen } = useSettingsWindowLocation();
  if (screen?.name === "clean-up") return <LastCleanUpScreen />;
  return (
    <Page id="machines-storage">
      <Section id="storage-power">
        <EverywhereRow id="keep-awake-while-agents-work" />
        <EverywhereRow id="background-activity" />
      </Section>
      <Section id="storage-space">
        <EverywhereRow id="storage-artifacts" />
        <SwitchRow id="delete-old-tool-calls" setting="deleteOldToolCalls" />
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

function useCleanUpMachines() {
  return useEnvironments().environments.filter(
    ({ connection, serverConfig }) =>
      connection.phase === "connected" &&
      serverConfig?.environment.capabilities.storageCleanupRun === true,
  );
}

/** What each connected machine says about its last clean-up, by itself or asked for. */
function useLastCleanUps() {
  const machines = useCleanUpMachines();
  const reports = useAtomValue(
    storageCleanupReportsAtom(environmentIdsKey(machines.map((machine) => machine.environmentId))),
  );
  if (reports.some((result) => result._tag === "Initial")) return null;
  return machines.flatMap(({ environmentId, label }, index) => {
    const result = reports[index];
    return result?._tag === "Success" && result.value !== null
      ? [{ environmentId, label, report: result.value }]
      : [];
  });
}

/** One line over all machines; the details say which machine did what. */
function LastCleanUp() {
  const gt = useGT();
  const m = useMessages();
  const { openScreen } = useSettingsWindowLocation();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const machines = useLastCleanUps();
  if (machines === null) return null;
  const reports = machines.map(({ report }) => report);
  const latest = reports
    .map(({ finishedAt }) => finishedAt)
    .toSorted()
    .at(-1);
  if (latest === undefined) return <T>It has not run yet.</T>;
  const sum = (count: (report: (typeof reports)[number]) => number) =>
    reports.reduce((total, report) => total + count(report), 0);
  const line = {
    when: formatRelativeTimeLabel(latest, m, now),
    size: formatBytes(sum((report) => report.bytesFreed)),
    kept: sum((report) => report.counts.kept),
    failed: sum((report) => report.counts.failed),
  };
  return (
    <InlineButton onClick={() => openScreen("clean-up")}>
      {line.failed > 0
        ? gt`Last clean-up ${{ when: line.when }}: ${{ size: line.size }} freed, ${{ kept: line.kept }} kept, ${{ failed: line.failed }} failed`
        : gt`Last clean-up ${{ when: line.when }}: ${{ size: line.size }} freed, ${{ kept: line.kept }} kept`}
    </InlineButton>
  );
}

function LastCleanUpScreen() {
  const gt = useGT();
  const reports = useLastCleanUps();
  return (
    <SubScreen
      title={gt`Last clean-up`}
      help={reports?.length === 0 ? <T>It has not run yet.</T> : undefined}
    >
      <Panel>
        {reports?.map(({ environmentId, label, report }) => (
          <Section key={environmentId} title={label}>
            <CleanupResults report={report} environmentLabel={label} />
          </Section>
        ))}
      </Panel>
    </SubScreen>
  );
}

function CleanUpNow() {
  const gt = useGT();
  const m = useMessages();
  const supported = useCleanUpMachines();
  const allowed = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const machines = supported.filter(({ environmentId }) => allowed.has(environmentId));
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    await Promise.all(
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
      }),
    ).finally(() => setBusy(false));
  };
  return (
    <Row
      id="storage-delete-now"
      note={<LastCleanUp />}
      control={
        <ButtonControl disabled={busy || machines.length === 0} onClick={() => void run()}>
          {busy ? gt`Cleaning up…` : <T>Clean up</T>}
        </ButtonControl>
      }
    />
  );
}
