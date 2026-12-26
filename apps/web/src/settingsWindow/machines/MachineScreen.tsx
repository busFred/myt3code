import { useAtomValue } from "@effect/atom-react";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  ENVIRONMENT_MACHINE_KINDS,
  ENVIRONMENT_NAME_MAX_LENGTH,
} from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ENVIRONMENT_MACHINE_KIND_LABELS } from "~/components/EnvironmentMachineIcon";
import { useConnectionDiagnosis } from "~/components/settings/ConnectionDiagnosisDetails";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";
import { forgetRemovedEnvironment, rememberRemovedEnvironment } from "~/state/pairedMachineLinks";
import { useEnvironmentScope } from "~/state/session";
import { resolveServerConfigVersionMismatch } from "~/versionSkew";

import { useSettingsWindowLocation } from "../location";
import {
  ButtonControl,
  SelectControl,
  SwitchControl,
  TextControl,
  ValueText,
} from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { type LinkPairOutcome, linkPairKey, planLinks } from "./machineLinks";
import type { ComputerRow } from "./machineList";
import { nameList } from "./MachineListSection";
import { removalWaitsFor } from "./machineRemoval";
import { confirmMine, linkMachinesAtom, machineListAtom, runLinks } from "./machinesState";
import { mineStore, openLinksStore, removalStore, sayComputer } from "./machinesStore";
import { blockText } from "./linkTexts";
import { removingAtom } from "./removing";

export function MachineScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { rows } = useAtomValue(machineListAtom);
  const { environments } = useEnvironments();
  const row = rows.find(
    (candidate): candidate is ComputerRow =>
      candidate.type === "computer" && candidate.environmentId === environmentId,
  );
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  if (row === undefined) {
    return <SubScreen title={gt`Machine`} help={<T>This machine is no longer in the list.</T>} />;
  }
  return (
    <SubScreen
      title={row.name}
      help={
        environment === undefined
          ? gt`Another machine links to it, but this app is not connected to it.`
          : environment.entry.enabled
            ? connectionStatusText(environment.connection, m)
            : gt`Switched off in this app.`
      }
    >
      {environment === undefined ? null : <MachineBasics environment={environment} />}
      <SignedInFrom row={row} />
      {environment === undefined ? null : <MachineConnection environment={environment} row={row} />}
      <RemoveRow row={row} environment={environment} />
    </SubScreen>
  );
}

function MachineBasics({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, serverConfig } = environment;
  const update = useUpdateEnvironmentSettings(environmentId);
  const online = environment.connection.phase === "connected";
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && online;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope) && online;
  const detected = serverConfig?.environment.platform.machine ?? "server";
  const hostname = serverConfig?.hostname;
  const canSwitch = serverConfig?.environment.capabilities.linkedAgentsSwitch === true;
  return (
    <Section id="machine-details" ofOneMachine>
      <Row
        id="connections-environment"
        help={hostname === undefined ? undefined : gt`Computer name: ${{ name: hostname }}`}
        control={
          <TextControl
            value={environment.label}
            maxLength={ENVIRONMENT_NAME_MAX_LENGTH}
            disabled={!canWrite || serverConfig?.environment.capabilities.environmentName !== true}
            onCommit={(name) => update({ environmentName: name.trim() })}
          />
        }
      />
      <Row
        id="environment-icon"
        control={
          <SelectControl
            value={resolveEnvironmentMachineKind(serverConfig)}
            disabled={!canWrite}
            options={ENVIRONMENT_MACHINE_KINDS.map((kind) => ({
              value: kind,
              label: m(ENVIRONMENT_MACHINE_KIND_LABELS[kind]),
            }))}
            onChange={(kind) => update({ environmentIcon: kind === detected ? null : kind })}
          />
        }
      />
      <Row
        name={<T>Agents on other machines can work here</T>}
        help={
          online && !canSwitch ? (
            <T>Update T3 Code there to change this.</T>
          ) : (
            <T>Off turns their agents away. Your machines can still sign in here.</T>
          )
        }
        control={
          <SwitchControl
            checked={serverConfig?.settings.allowLinkedAgents !== false}
            disabled={!canWriteAccess || !canSwitch}
            onChange={(allowLinkedAgents) => update({ allowLinkedAgents })}
          />
        }
      />
    </Section>
  );
}

/** What counts as this computer, and why. Nothing with access is hidden without a word. */
function SignedInFrom({ row }: { readonly row: ComputerRow }) {
  const { openScreen } = useSettingsWindowLocation();
  if (row.clients.length === 0) return null;
  return (
    <Section title={<T>Signed in from it</T>}>
      {row.clients.map(({ device, by }) => (
        <Row
          key={device.id}
          name={device.name}
          help={
            by === "said" ? (
              <T>You said it is on this computer.</T>
            ) : device.thisClient ? (
              <T>This app.</T>
            ) : (
              <T>Its own app.</T>
            )
          }
          control={
            by === "said" ? (
              <>
                <ButtonControl onClick={() => sayComputer(device.id, null)}>
                  <T>Not from here</T>
                </ButtonControl>
                <ButtonControl onClick={() => openScreen("client", device.id)}>
                  <T>Open</T>
                </ButtonControl>
              </>
            ) : undefined
          }
        />
      ))}
    </Section>
  );
}

function MachineConnection({
  environment,
  row,
}: {
  readonly environment: EnvironmentPresentation;
  readonly row: ComputerRow;
}) {
  const gt = useGT();
  const m = useMessages();
  const { openScreen, go } = useSettingsWindowLocation();
  const machines = useAtomValue(linkMachinesAtom);
  const removing = useAtomValue(removingAtom);
  const mine = useAtomValue(mineStore.atom);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, LinkPairOutcome>>(new Map());
  const { diagnosis } = useConnectionDiagnosis(environment);
  const mismatch = resolveServerConfigVersionMismatch(environment.serverConfig, m);
  const isMine = mine?.includes(row.environmentId) === true;
  const chosen = new Set([...(mine ?? []), row.environmentId]);
  const plan = planLinks({ machines, chosen, removing, around: row.environmentId });
  const labelOf = (id: EnvironmentId) =>
    machines.find((machine) => machine.environmentId === id)?.label ?? id;
  const others = [
    ...new Set(plan.map(({ from, to }) => (from === row.environmentId ? to : from))),
  ].map(labelOf);
  const link = async () => {
    setBusy(true);
    setOutcomes(new Map());
    confirmMine([...chosen], [], new Set([row.environmentId]));
    await runLinks(plan, (pair, outcome) =>
      setOutcomes((current) => new Map(current).set(linkPairKey(pair), outcome)),
    ).finally(() => setBusy(false));
  };
  const online = environment.connection.phase === "connected";
  // Taking a machine off the list ends no link, and a link gives access.
  const stillLinked =
    !isMine &&
    machines.some((machine) =>
      machine.links?.some((held) =>
        machine.environmentId === row.environmentId
          ? mine?.includes(held.environmentId)
          : held.environmentId === row.environmentId && mine?.includes(machine.environmentId),
      ),
    );
  return (
    <Section title={<T>Connection</T>}>
      {canLeave(environment) ? <UseHere environment={environment} /> : null}
      {online || !environment.entry.enabled ? null : (
        <Row
          name={<T>Status</T>}
          help={diagnosis?.headline ?? connectionStatusText(environment.connection, m)}
          control={
            <>
              {diagnosis === null ? null : (
                <ButtonControl onClick={() => openScreen("why", row.environmentId)}>
                  <T context="button, opens the reason a machine can't be reached">Why?</T>
                </ButtonControl>
              )}
              <ButtonControl
                onClick={() =>
                  void runAtomCommand(
                    appAtomRegistry,
                    environmentCatalog.retryNow,
                    row.environmentId,
                  )
                }
              >
                <T>Try again</T>
              </ButtonControl>
            </>
          }
        />
      )}
      {mine === null || machines.length < 2 ? null : (
        <Row
          name={<T>Your other machines</T>}
          help={
            !isMine
              ? stillLinked
                ? gt`Not on your list, so it gets none of your settings. Its links with your machines stay, and give access, until you remove it.`
                : gt`Not on your list, so it gets none of your settings and no links.`
              : others.length === 0
                ? gt`Linked with all of them, both ways.`
                : gt`Not fully linked with ${{ machines: nameList(others, m) }}.`
          }
          note={
            [...outcomes].some(([, outcome]) => outcome.kind !== "done") ? (
              <ul className="text-muted-foreground">
                {plan.flatMap((step) => {
                  const outcome = outcomes.get(linkPairKey(step));
                  return outcome === undefined || outcome.kind === "done"
                    ? []
                    : [
                        <li key={linkPairKey(step)}>
                          {`${labelOf(step.from)} → ${labelOf(step.to)}: ${
                            outcome.kind === "blocked"
                              ? blockText(outcome.reason, labelOf(step.to), m)
                              : (outcome.detail ?? gt`It did not work.`)
                          }`}
                        </li>,
                      ];
                })}
              </ul>
            ) : undefined
          }
          control={
            isMine && others.length === 0 ? undefined : (
              <>
                {stillLinked ? (
                  <ButtonControl
                    variant="destructive-outline"
                    onClick={() => openScreen("remove", row.environmentId)}
                  >
                    <T>Remove</T>
                  </ButtonControl>
                ) : null}
                <ButtonControl disabled={busy || !online} onClick={() => void link()}>
                  {busy
                    ? gt`Linking…`
                    : isMine
                      ? gt({ context: "verb, link this machine" })`Link`
                      : gt`This is mine`}
                </ButtonControl>
              </>
            )
          }
        />
      )}
      <Row
        name={<T>Addresses</T>}
        help={<T>The first one that works is used.</T>}
        control={
          <ButtonControl onClick={() => openScreen("addresses", row.environmentId)}>
            <T>Edit</T>
          </ButtonControl>
        }
      />
      {row.thisComputer ? (
        <Row
          name={<T>Network and sharing</T>}
          control={
            <ButtonControl onClick={() => go({ page: "machines-network" })}>
              <T>Open</T>
            </ButtonControl>
          }
        />
      ) : null}
      <Row
        name={<T>Version</T>}
        control={
          mismatch === null ? (
            <ValueText>{environment.serverConfig?.environment.serverVersion ?? ""}</ValueText>
          ) : (
            <ButtonControl onClick={() => go({ page: "updates" })}>
              <T>Update</T>
            </ButtonControl>
          )
        }
      />
    </Section>
  );
}

/** The app's own machine has no connection of its own to end. */
const canLeave = ({ entry }: EnvironmentPresentation) =>
  entry.target._tag !== "PrimaryConnectionTarget" && !isDesktopLocalConnectionTarget(entry.target);

function UseHere({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, entry } = environment;
  const setEnabled = async (enabled: boolean) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      environmentCatalog.setEnabled,
      { environmentId, enabled },
      { reportFailure: false },
    );
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Not changed`,
      description: atomCommandFailureMessage(result, m),
    });
  };
  return (
    <Row
      name={<T>Use it in this app</T>}
      help={<T>Off, it stays in your list and keeps its access.</T>}
      control={<SwitchControl checked={entry.enabled} onChange={(on) => void setEnabled(on)} />}
    />
  );
}

/** Takes a machine out of this app only. Nothing is signed out, so no removal is recorded. */
function ForgetHere({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const { go } = useSettingsWindowLocation();
  const { environmentId, label } = environment;
  // Only this app finishes a removal it started, so it has to keep reaching the machines left.
  const waiting = useAtomValue(removalStore.atom).find((removal) =>
    removalWaitsFor(removal).some((machine) => machine.environmentId === environmentId),
  );
  const forget = async () => {
    const sure = await requestConfirmDialog(
      gt`Forget ${{ machine: label }} on this device? It keeps its access to your other machines.`,
      { variant: "destructive" },
    );
    if (sure !== true) return;
    // First, so that nothing adds it again by itself while it goes.
    rememberRemovedEnvironment(environmentId);
    const result = await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId, {
      reportFailure: false,
    });
    if (result._tag === "Success") {
      openLinksStore.update((pairs) =>
        pairs.filter(({ from, to }) => from !== environmentId && to !== environmentId),
      );
      // Only here: the other devices and the servers keep it on their lists.
      mineStore.update((mine) => mine?.filter((id) => id !== environmentId) ?? null);
      return go({ page: "machines-list" });
    }
    forgetRemovedEnvironment(environmentId);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Not forgotten`,
      description: atomCommandFailureMessage(result, m),
    });
  };
  return (
    <Row
      name={<T>Forget it on this device only</T>}
      help={
        waiting === undefined ? (
          <T>It keeps its access to your other machines. To end that, remove it.</T>
        ) : (
          gt`Removing ${{ name: waiting.name }} still waits for this machine. Finish or stop that first.`
        )
      }
      control={
        <ButtonControl disabled={waiting !== undefined} onClick={() => void forget()}>
          <T context="verb, takes a machine out of this app">Forget</T>
        </ButtonControl>
      }
    />
  );
}

function RemoveRow({
  row,
  environment,
}: {
  readonly row: ComputerRow;
  readonly environment: EnvironmentPresentation | undefined;
}) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const reason = useKeepReason(row);
  return (
    <Section title={<T>Remove</T>}>
      <Row
        name={gt`Remove ${{ machine: row.name }}`}
        help={
          reason ?? (
            <T>Signs out its app, browsers and VS Code everywhere. Its sessions stay on it.</T>
          )
        }
        control={
          <ButtonControl
            variant="destructive-outline"
            disabled={reason !== null}
            onClick={() => openScreen("remove", row.environmentId)}
          >
            <T>Remove</T>
          </ButtonControl>
        }
      />
      {environment !== undefined && canLeave(environment) ? (
        <ForgetHere environment={environment} />
      ) : null}
    </Section>
  );
}

/** Why a computer cannot be removed from here: it would cut off the app doing it. */
export function useKeepReason(row: Pick<ComputerRow, "environmentId" | "thisComputer">) {
  const gt = useGT();
  const { presentationById } = useEnvironments();
  if (row.thisComputer) return gt`You are on it. Remove it from another machine.`;
  return presentationById.get(row.environmentId)?.entry.target._tag === "PrimaryConnectionTarget"
    ? gt`This page comes from it. Remove it from another machine.`
    : null;
}
