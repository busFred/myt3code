import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isNeverExpiring } from "@t3tools/contracts/auth";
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
  firstTicks,
  isTicked,
  type LinkMachine,
  type LinkPairOutcome,
  linkPairKey,
  type LinkPairPlan,
  planLinks,
} from "./machineLinks";
import {
  type ComputerRow,
  linkState,
  type MachineClient,
  signInsToKeep,
  suggestComputer,
} from "./machineList";
import { nameList } from "./MachineListSection";
import {
  confirmMine,
  keepSignedIn,
  linkMachinesAtom,
  machineListAtom,
  machineSourcesAtom,
  runLinks,
} from "./machinesState";
import { markAsked, mineStore, saidStore } from "./machinesStore";
import { TickRow } from "./RemoveScreen";
import { removedMachinesAtom, removingAtom } from "./removing";
import { useReadWait } from "./useReadWait";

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
  return (id: EnvironmentId, plan: ReadonlyArray<LinkPairPlan>, keepsApp: boolean) => {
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
      ...(keepsApp ? [gt`Its app stays signed in, with no end date`] : []),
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
  const removed = useAtomValue(removedMachinesAtom);
  const mine = useAtomValue(mineStore.atom);
  const { presentationById } = useEnvironments();
  const local = useAtomValue(localEnvironmentIdAtom);
  const planText = usePlanText(machines);
  const sources = useAtomValue(machineSourcesAtom);
  const localList =
    (local === null ? null : presentationById.get(local)?.serverConfig?.settings.ownMachines) ?? [];
  /** Set once every machine was read, or the wait is over. Nothing is ticked by itself after that. */
  const [start, setStart] = useState<{
    readonly first: ReadonlySet<EnvironmentId>;
    readonly machines: ReadonlyArray<EnvironmentId>;
    readonly apps: ReadonlySet<string>;
  } | null>(null);
  const waited = useReadWait();
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [running, setRunning] = useState(false);
  const [plan, setPlan] = useState<ReadonlyArray<LinkPairPlan> | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, LinkPairOutcome>>(new Map());

  const offered = machines.filter((machine) => !removing.has(machine.environmentId));
  // Off is fine: it is linked later. A limited sign-in or a managed machine is never offered.
  const notOffered = (machine: LinkMachine) =>
    machine.online && (machine.limited || !machine.canLink);
  const isPicked = (key: string) => picked.get(key) ?? start?.apps.has(key) === true;
  const ticked = offered.filter(
    (machine) =>
      isTicked(start?.first ?? null, picked, machine.environmentId) &&
      // Removed on another device, which may be heard of only now: a tick of their own takes it back.
      (picked.get(machine.environmentId) === true || !removed.has(machine.environmentId)) &&
      // One that can't be changed here keeps the place it has.
      (!notOffered(machine) || mine?.includes(machine.environmentId) === true),
  );
  const confirmed = new Set(ticked.map((machine) => machine.environmentId));
  const chosen = new Set(
    ticked.flatMap((machine) => (notOffered(machine) ? [] : [machine.environmentId])),
  );
  // One the user removed is only taken back by a tick of its own.
  const tickable = offered.filter(
    (machine) => !notOffered(machine) && !removed.has(machine.environmentId),
  );
  const isAlone = (ids: Iterable<EnvironmentId>) => [...ids].every((id) => id === local);
  // This machine alone is shared with nobody, and all others would read as not the user's.
  const saysNothing = tickable.length > 1 && isAlone(confirmed) && isAlone(mine ?? []);
  const nextPlan = planLinks({ machines, chosen, removing });
  const computers = rows.filter((row): row is ComputerRow => row.type === "computer");
  const clients = rows.flatMap((row) => (row.type === "client" ? [row] : []));
  const phones = clients.filter(({ device, limited }) => device.phone && !limited && ends(device));
  const suggested = clients.flatMap(({ device }) => {
    const environmentId = suggestComputer(device, computers);
    const name = computers.find((row) => row.environmentId === environmentId)?.name;
    return environmentId === null || name === undefined ? [] : [{ device, environmentId, name }];
  });
  const isConnecting = (id: EnvironmentId) => {
    const phase = presentationById.get(id)?.connection.phase;
    return phase === "connecting" || phase === "reconnecting";
  };
  if (
    start === null &&
    (waited ||
      offered.every(
        (machine) =>
          !isConnecting(machine.environmentId) &&
          (!machine.online || machine.limited || machine.links !== null),
      ))
  ) {
    setStart({
      first: firstTicks({
        local,
        added,
        mine,
        localList,
        isRemoved: (id) => removed.has(id),
      }),
      machines: machines.map((machine) => machine.environmentId),
      apps: new Set(suggested.map(({ device }) => device.id)),
    });
  }
  const linkedWithLocal = (id: EnvironmentId) => {
    const own = sources.find((source) => source.environmentId === local);
    const other = sources.find((source) => source.environmentId === id);
    return (
      own !== undefined &&
      other !== undefined &&
      linkState(own, id) === "full" &&
      linkState(other, own.environmentId) === "full"
    );
  };
  /** The machines the user was asked about here. Others are offered later. */
  const asked = added === undefined ? (start?.machines ?? []) : [added];
  const flip = (key: string, on: boolean) => setPicked((current) => new Map(current).set(key, on));
  const labelOf = (id: EnvironmentId) =>
    machines.find((machine) => machine.environmentId === id)?.label ?? id;

  const kept = signInsToKeep({
    computers,
    tickedPhones: phones.flatMap(({ device }) => (isPicked(device.id) ? [device] : [])),
    chosen,
  });
  /** Whether confirming keeps an app of this computer signed in that would be signed out. */
  const keepsApp = (id: EnvironmentId) =>
    signInsToKeep({
      computers: computers.filter((row) => row.environmentId === id),
      tickedPhones: [],
      chosen,
    }).length > 0;

  const run = async (steps: ReadonlyArray<LinkPairPlan>) => {
    setRunning(true);
    setPlan((current) => current ?? steps);
    await runLinks(steps, (pair, outcome) =>
      setOutcomes((current) => new Map(current).set(linkPairKey(pair), outcome)),
    ).finally(() => setRunning(false));
  };
  const confirm = async () => {
    const apps = suggested.filter(({ device }) => isPicked(device.id));
    saidStore.update((said) => ({
      ...said,
      ...Object.fromEntries(apps.map(({ device, environmentId }) => [device.id, environmentId])),
    }));
    confirmMine(
      [...confirmed],
      offered.flatMap(({ environmentId }) => (confirmed.has(environmentId) ? [] : [environmentId])),
      new Set([
        ...offered.flatMap(({ environmentId }) =>
          picked.get(environmentId) === true ? [environmentId] : [],
        ),
        ...(added === undefined ? [] : [added]),
      ]),
    );
    markAsked([...asked, ...confirmed]);
    if (nextPlan.length === 0) go({ page: "machines-list" });
    else await run(nextPlan);
    await keepSignedIn(kept);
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
          <Button
            size="sm"
            disabled={start === null || confirmed.size === 0 || saysNothing}
            onClick={() => void confirm()}
          >
            <T>Confirm</T>
          </Button>
          <ButtonControl
            onClick={() => {
              markAsked(asked);
              go({ page: "machines-list" });
            }}
          >
            <T>Not now</T>
          </ButtonControl>
          {start === null ? (
            <p role="status" className="self-center text-sm text-muted-foreground">
              <T>Reading your machines. This takes a few seconds.</T>
            </p>
          ) : saysNothing ? (
            <p role="status" className="self-center text-sm text-muted-foreground">
              <T>Tick your other machines too.</T>
            </p>
          ) : null}
        </>
      }
    >
      <div className="mt-3 flex items-center gap-3">
        <p className="text-sm">
          <T>Tick the ones that are yours.</T>
        </p>
        {tickable.every(({ environmentId }) => confirmed.has(environmentId)) ? null : (
          <ButtonControl
            disabled={start === null}
            onClick={() => {
              const all = tickable.map(({ environmentId }) => environmentId);
              // No tick of its own, which would take back a removal heard of later.
              setStart((current) =>
                current === null
                  ? null
                  : { ...current, first: new Set([...current.first, ...all]) },
              );
              setPicked(
                (current) => new Map([...current].filter(([key]) => !all.some((id) => id === key))),
              );
            }}
          >
            <T>Tick all</T>
          </ButtonControl>
        )}
      </div>
      <Section title={<T>Computers</T>}>
        {offered.map((machine) => {
          const blocked = notOffered(machine);
          const connecting = isConnecting(machine.environmentId);
          const managed =
            presentationById.get(machine.environmentId)?.serverConfig?.managedPolicy !== undefined;
          return (
            <TickRow
              key={machine.environmentId}
              name={machine.label}
              disabled={blocked || start === null}
              checked={confirmed.has(machine.environmentId)}
              note={
                linkedWithLocal(machine.environmentId) &&
                !confirmed.has(machine.environmentId) &&
                !removed.has(machine.environmentId) ? (
                  <T>Already linked both ways</T>
                ) : removed.has(machine.environmentId) ? (
                  <T>You removed it. Tick it only if you have it back.</T>
                ) : undefined
              }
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
                      : planText(machine.environmentId, nextPlan, keepsApp(machine.environmentId))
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
              help={
                <T>
                  Going by a name it chose itself. This only shows it under that computer; its
                  sign-in stays as it is.
                </T>
              }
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
              help={
                <T>
                  It chose this name itself. If ticked, it stays signed in on your machines, with no
                  end date.
                </T>
              }
              checked={isPicked(device.id)}
              onChange={(on) => flip(device.id, on)}
            />
          ))}
        </Section>
      )}
    </SubScreen>
  );
}
