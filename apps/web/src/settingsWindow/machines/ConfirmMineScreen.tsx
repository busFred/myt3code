import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, isNeverExpiring } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useEnvironments } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { blockText } from "./linkTexts";
import {
  type LinkMachine,
  type LinkPairOutcome,
  linkPairKey,
  type LinkPairPlan,
  planLinks,
} from "./machineLinks";
import { type ComputerRow, type MachineClient, suggestComputer } from "./machineList";
import { nameList } from "./MachineListSection";
import {
  confirmMine,
  keepSignedIn,
  linkMachinesAtom,
  machineListAtom,
  runLinks,
} from "./machinesState";
import { markAsked, mineStore, saidStore } from "./machinesStore";
import { TickRow } from "./RemoveScreen";
import { removingAtom } from "./removing";

const ends = (device: MachineClient) =>
  device.places.some(({ session }) => session !== null && !isNeverExpiring(session.expiresAt));

/** What confirming changes for one machine, in words. */
function usePlanText(machines: ReadonlyArray<LinkMachine>) {
  const gt = useGT();
  const m = useMessages();
  const names = (ids: ReadonlyArray<EnvironmentId>) =>
    nameList(
      [...new Set(ids)].map(
        (id) => machines.find((machine) => machine.environmentId === id)?.label ?? id,
      ),
      m,
    );
  return (id: EnvironmentId, plan: ReadonlyArray<LinkPairPlan>) => {
    const own = plan.filter((step) => step.from === id || step.to === id);
    const outgoing = own.flatMap((step) =>
      step.action === "link" && step.from === id ? [step.to] : [],
    );
    const incoming = own.flatMap((step) =>
      step.action === "link" && step.to === id ? [step.from] : [],
    );
    const kept = own.some((step) => step.action === "keep");
    const parts = [
      ...(outgoing.length === 0
        ? []
        : [gt`Its agents can then work on ${{ machines: names(outgoing) }}`]),
      ...(incoming.length === 0
        ? []
        : [gt`Agents on ${{ machines: names(incoming) }} can then work on it`]),
      ...(kept ? [gt`Its links no longer end`] : []),
    ];
    return parts.length === 0 ? gt`Nothing changes.` : `${parts.join(". ")}.`;
  };
}

/**
 * "These are my machines": every computer with what would change, one button for all of them.
 * `added` is a machine that was just added, so its links are the ones to make.
 */
export function ConfirmMineScreen({ added }: { readonly added?: EnvironmentId | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const { go } = useSettingsWindowLocation();
  const machines = useAtomValue(linkMachinesAtom);
  const { rows } = useAtomValue(machineListAtom);
  const removing = useAtomValue(removingAtom);
  const mine = useAtomValue(mineStore.atom);
  const { presentationById } = useEnvironments();
  const local = useAtomValue(localEnvironmentIdAtom);
  const planText = usePlanText(machines);
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [running, setRunning] = useState(false);
  const [plan, setPlan] = useState<ReadonlyArray<LinkPairPlan> | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, LinkPairOutcome>>(new Map());

  const offered = machines.filter((machine) => !removing.has(machine.environmentId));
  // Off is fine: it is linked later. A limited sign-in or a managed machine is never offered.
  const notOffered = (machine: LinkMachine) =>
    machine.online && (machine.limited || !machine.canLink);
  // Ticked from the start only where a full link shows it already belongs with the others: a
  // server this app merely signed in to, such as a shared one, takes a tick of the user's own.
  const linkedAlready = (id: EnvironmentId) =>
    machines.some((machine) =>
      machine.links?.some(
        (link) =>
          link.access === "full-access" &&
          link.status !== "expired" &&
          (machine.environmentId === id || link.environmentId === id),
      ),
    );
  const isPicked = (key: string, initial = true) => picked.get(key) ?? initial;
  const chosen = new Set(
    offered.flatMap((machine) =>
      !notOffered(machine) &&
      isPicked(
        machine.environmentId,
        machine.environmentId === added ||
          machine.environmentId === local ||
          (mine === null
            ? linkedAlready(machine.environmentId)
            : mine.includes(machine.environmentId)),
      )
        ? [machine.environmentId]
        : [],
    ),
  );
  const nextPlan = planLinks({ machines, chosen, removing });
  const computers = rows.filter((row): row is ComputerRow => row.type === "computer");
  const clients = rows.flatMap((row) => (row.type === "client" ? [row] : []));
  const phones = clients.filter(({ device, limited }) => device.phone && !limited && ends(device));
  const suggested = clients.flatMap(({ device }) => {
    const environmentId = suggestComputer(device, computers);
    const name = computers.find((row) => row.environmentId === environmentId)?.name;
    return environmentId === null || name === undefined ? [] : [{ device, environmentId, name }];
  });
  const flip = (key: string, on: boolean) => setPicked((current) => new Map(current).set(key, on));
  const labelOf = (id: EnvironmentId) =>
    machines.find((machine) => machine.environmentId === id)?.label ?? id;

  const run = async (steps: ReadonlyArray<LinkPairPlan>) => {
    setRunning(true);
    setPlan((current) => current ?? steps);
    await runLinks(steps, (pair, outcome) =>
      setOutcomes((current) => new Map(current).set(linkPairKey(pair), outcome)),
    ).finally(() => setRunning(false));
  };
  const confirm = async () => {
    const ticked = suggested.filter(({ device }) => isPicked(device.id));
    saidStore.update((said) => ({
      ...said,
      ...Object.fromEntries(ticked.map(({ device, environmentId }) => [device.id, environmentId])),
    }));
    confirmMine([...chosen]);
    markAsked(machines.map((machine) => machine.environmentId));
    await run(nextPlan);
    await keepSignedIn([
      ...computers.flatMap((row) =>
        chosen.has(row.environmentId) ? row.clients.map(({ device }) => device) : [],
      ),
      ...ticked.flatMap(({ device, environmentId }) => (chosen.has(environmentId) ? [device] : [])),
      ...phones.flatMap(({ device }) => (isPicked(device.id) ? [device] : [])),
    ]);
  };

  if (plan !== null) {
    const failed = plan.filter((step) => {
      const outcome = outcomes.get(linkPairKey(step));
      return outcome !== undefined && outcome.kind !== "done";
    });
    return (
      <SubScreen
        title={gt`These are my machines`}
        help={
          running
            ? gt`${{ done: outcomes.size }} of ${{ all: plan.length }} done`
            : failed.length === 0
              ? gt`All linked, both ways.`
              : gt`The rest is linked. What was off is linked when this app reaches it.`
        }
        footer={
          running ? undefined : (
            <>
              <Button size="sm" onClick={() => go({ page: "machines-list" })}>
                <T>Done</T>
              </Button>
              {failed.length === 0 ? null : (
                <ButtonControl
                  onClick={() => {
                    const again = new Set(failed.map(linkPairKey));
                    void run(nextPlan.filter((step) => again.has(linkPairKey(step))));
                  }}
                >
                  <T>Try again</T>
                </ButtonControl>
              )}
            </>
          )
        }
      >
        <Section>
          {plan.map((step) => {
            const outcome = outcomes.get(linkPairKey(step));
            return (
              <Row
                key={linkPairKey(step)}
                name={`${labelOf(step.from)} → ${labelOf(step.to)}`}
                help={
                  outcome === undefined
                    ? running
                      ? gt`Waiting…`
                      : undefined
                    : outcome.kind === "done"
                      ? gt`Linked`
                      : outcome.kind === "blocked"
                        ? blockText(outcome.reason, labelOf(step.to), m)
                        : (outcome.detail ?? gt`It did not work.`)
                }
              />
            );
          })}
        </Section>
      </SubScreen>
    );
  }

  return (
    <SubScreen
      title={gt`These are my machines`}
      help={
        added === undefined
          ? gt`Everything ticked can use everything else ticked, with full access and no end date, until you remove it. Your settings are kept the same on them, and on no others.`
          : gt`${{ machine: labelOf(added) }} is added. Link it with the others: each can then use the others, with full access and no end date, until you remove it.`
      }
      footer={
        <>
          <Button size="sm" disabled={chosen.size < 2} onClick={() => void confirm()}>
            <T>Confirm</T>
          </Button>
          <ButtonControl
            onClick={() => {
              markAsked(machines.map((machine) => machine.environmentId));
              go({ page: "machines-list" });
            }}
          >
            <T>Not now</T>
          </ButtonControl>
        </>
      }
    >
      <Section title={<T>Computers</T>}>
        {offered.map((machine) => {
          const blocked = notOffered(machine);
          const phase = presentationById.get(machine.environmentId)?.connection.phase;
          const connecting = phase === "connecting" || phase === "reconnecting";
          const managed =
            presentationById.get(machine.environmentId)?.serverConfig?.managedPolicy !== undefined;
          return (
            <TickRow
              key={machine.environmentId}
              name={machine.label}
              disabled={blocked}
              checked={chosen.has(machine.environmentId)}
              onChange={(on) => flip(machine.environmentId, on)}
              help={
                blocked
                  ? machine.limited
                    ? gt`Stays as it is: this app has limited access there.`
                    : managed
                      ? gt`Stays as it is: its organization manages it.`
                      : gt`Stays as it is: update T3 Code there first.`
                  : connecting
                    ? gt`Connecting…`
                    : !machine.online
                      ? gt`Off now. It is linked when this app reaches it.`
                      : planText(machine.environmentId, nextPlan)
              }
            />
          );
        })}
      </Section>
      {suggested.length === 0 ? null : (
        <Section title={<T>Apps that seem to be on them</T>}>
          {suggested.map(({ device, name }) => (
            <TickRow
              key={device.id}
              name={gt`${{ app: device.name }} is on ${{ computer: name }}`}
              help={<T>Going by its name. Only shows it under that computer.</T>}
              checked={isPicked(device.id)}
              onChange={(on) => flip(device.id, on)}
            />
          ))}
        </Section>
      )}
      {phones.length === 0 ? null : (
        <Section title={<T>Phones and tablets</T>}>
          {phones.map(({ device }) => (
            <TickRow
              key={device.id}
              name={device.name}
              help={<T>Its sign-ins no longer end by themselves.</T>}
              checked={isPicked(device.id)}
              onChange={(on) => flip(device.id, on)}
            />
          ))}
        </Section>
      )}
    </SubScreen>
  );
}
