import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, type M, msg } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { toastManager } from "~/components/ui/toast";
import { useEnvironments } from "~/state/environments";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { findClient } from "./ClientScreen";
import { cameThrough, type ComputerRow, isStrayLink, type MachineClient } from "./machineList";
import { nameList, OpenRemovalScreenBody } from "./MachineListSection";
import { useKeepReason } from "./MachineScreen";
import { removalGoesOn } from "./machineRemoval";
import {
  answerTakenBack,
  canFinishRemovalOn,
  finishRemovals,
  machineListAtom,
  machineSourcesAtom,
  openToConnectAtom,
  startRemoval,
  stopRemoval,
} from "./machinesState";
import { removalStore } from "./machinesStore";
import { sharedRemovalsAtom, takenBackAtom } from "./removing";
import { useReadWait } from "./useReadWait";

/** A row with a tick, for things the user chooses from. */
export function TickRow({
  checked,
  onChange,
  name,
  help,
  note,
  disabled,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly name: ReactNode;
  readonly help?: ReactNode;
  readonly note?: ReactNode;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <Row
      name={<label htmlFor={id}>{name}</label>}
      help={help}
      note={note}
      control={
        <Checkbox
          id={id}
          checked={checked}
          disabled={disabled === true}
          onCheckedChange={(next) => onChange(next === true)}
        />
      }
    />
  );
}

export function RemoveComputerScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const list = useAtomValue(machineListAtom);
  const row = list.rows.find(
    (candidate): candidate is ComputerRow =>
      candidate.type === "computer" && candidate.environmentId === environmentId,
  );
  return row === undefined ? (
    <SubScreen title={gt`Remove`} help={<T>This machine is no longer in the list.</T>} />
  ) : (
    <RemoveForm name={row.name} computer={row} own={row.clients.map(({ device }) => device)} />
  );
}

export function RemoveClientScreen({ id }: { readonly id: string }) {
  const gt = useGT();
  const device = findClient(useAtomValue(machineListAtom), id);
  return device === undefined ? (
    <SubScreen title={gt`Remove`} help={<T>It is no longer signed in.</T>} />
  ) : (
    <RemoveForm name={device.name} computer={null} own={[device]} />
  );
}

/** A link whose machine is not in the list: all that is known of it is the name it gave. */
export function RemoveLinkScreen({ name }: { readonly name: string }) {
  return <RemoveForm name={name} computer={null} own={[]} linkOnly />;
}

/** Says everything a removal signs out before it starts, and what it cannot promise. */
function RemoveForm({
  name,
  computer,
  own,
  linkOnly = false,
}: {
  readonly name: string;
  readonly computer: ComputerRow | null;
  readonly own: ReadonlyArray<MachineClient>;
  readonly linkOnly?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { go } = useSettingsWindowLocation();
  const { rows, links } = useAtomValue(machineListAtom);
  const sources = useAtomValue(machineSourcesAtom);
  const { environments } = useEnvironments();
  const keepReason = useKeepReason(
    computer ?? { environmentId: "" as EnvironmentId, thisComputer: false },
  );
  // The removed computer's own claims go anyway. What any other machine claims is only its word.
  const linkSignIns = links.filter(
    (link) =>
      (link.claimedBy === null || link.claimedBy.environmentId !== computer?.environmentId) &&
      (link.saysFrom === name || (!linkOnly && isStrayLink(link))),
  );
  const linkNames =
    computer === null && !linkOnly ? [] : [...new Set(linkSignIns.map(({ saysFrom }) => saysFrom))];
  const claimers = (saysFrom: string) => [
    ...new Set(
      linkSignIns.flatMap((link) =>
        link.saysFrom === saysFrom && link.claimedBy !== null ? [link.claimedBy.label] : [],
      ),
    ),
  ];
  const [pickedNames, setPickedNames] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isPicked = (saysFrom: string) => pickedNames.get(saysFrom) ?? saysFrom === name;
  // Its sign-ins are known only from these lists: without them it would stay signed in somewhere.
  const waited = useReadWait();
  const isReading =
    !waited &&
    sources.some((source) => source.online && (source.access === null || source.links === null));
  const openToConnect = useAtomValue(openToConnectAtom);
  const [askConnect, setAskConnect] = useState(true);
  const [also, setAlso] = useState<ReadonlySet<string>>(new Set());
  const labelOf = (id: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === id)?.label ?? id;
  const others = sources.filter((source) => source.environmentId !== computer?.environmentId);
  const off = others.filter((source) => !source.online);
  const refused = others.filter(
    (source) => source.online && !canFinishRemovalOn(source.environmentId),
  );
  const notSaved = rows.flatMap((row) =>
    row.type === "computer" && !row.saved && row.environmentId !== computer?.environmentId
      ? [row.name]
      : [],
  );
  const through =
    computer === null
      ? []
      : rows.flatMap((row) =>
          row.type === "client" && !row.device.thisClient && cameThrough(row.device, name)
            ? [row.device]
            : [],
        );
  const flip = (set: ReadonlySet<string>, value: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };
  const blocked = computer !== null && keepReason !== null;
  return (
    <SubScreen
      title={gt`Remove ${{ name }}`}
      help={blocked ? keepReason : undefined}
      footer={
        <>
          <Button
            size="sm"
            variant="destructive"
            disabled={blocked || isReading || own.some((device) => device.thisClient)}
            onClick={() => {
              const isMarked = startRemoval({
                name,
                computer,
                clients: [...own, ...through.filter((device) => also.has(device.id))],
                // Its own name goes along unasked: a machine that has not answered may know it too.
                linkNames: [
                  ...new Set([...linkNames, ...(computer === null && !linkOnly ? [] : [name])]),
                ].filter(isPicked),
                askConnect: askConnect && openToConnect.length > 0,
              });
              if (!isMarked) sayNotMarked(name, m);
              go({ page: "machines-list" });
            }}
          >
            <T>Remove</T>
          </Button>
          <ButtonControl onClick={() => go({ page: "machines-list" })}>
            <T>Cancel</T>
          </ButtonControl>
          {isReading && !blocked ? (
            <p role="status" className="self-center text-sm text-muted-foreground">
              <T>Reading your machines. This takes a few seconds.</T>
            </p>
          ) : null}
        </>
      }
    >
      <Section title={<T>Signs out</T>}>
        {own.map((device) => (
          <Row
            key={device.id}
            name={device.name}
            help={gt`On ${{ machines: nameList([...new Set(device.places.map((place) => labelOf(place.environmentId)))], m) }}`}
          />
        ))}
        {computer === null ? null : (
          <Row
            name={<T>Its links</T>}
            help={<T>Agents there can't work on your other machines, and yours not on it.</T>}
          />
        )}
        <Row
          name={<T>Codes that were not used yet</T>}
          help={<T>All of them, on every machine. Which device asked for one is not known.</T>}
        />
      </Section>
      {linkNames.length === 0 ? null : (
        <Section title={<T>Link sign-ins that may be its own</T>}>
          {linkNames.map((saysFrom) => (
            <TickRow
              key={saysFrom}
              name={saysFrom}
              help={
                off.some(({ label }) => label === saysFrom)
                  ? gt`Probably your ${{ machine: saysFrom }}, which is off now.`
                  : gt`Calls itself that on ${{ machines: nameList([...new Set(linkSignIns.filter((l) => l.saysFrom === saysFrom).map((l) => labelOf(l.environmentId)))], m) }}. Sign it out too if it is this machine.`
              }
              note={
                claimers(saysFrom).length === 0
                  ? undefined
                  : gt`${{ machines: nameList(claimers(saysFrom), m) }} says one of them is its own. Any machine can say that.`
              }
              checked={isPicked(saysFrom)}
              onChange={(on) => setPickedNames((current) => new Map(current).set(saysFrom, on))}
            />
          ))}
        </Section>
      )}
      {openToConnect.length === 0 ? null : (
        <Section title={<T>T3 Connect</T>}>
          <TickRow
            name={<T>Ask before a new T3 Connect device joins</T>}
            help={gt`Without this it can come straight back to ${{ machines: nameList(openToConnect.map(labelOf), m) }} while it is signed in to your T3 Connect account.`}
            checked={askConnect}
            onChange={setAskConnect}
          />
        </Section>
      )}
      {through.length === 0 ? null : (
        <Section title={<T>Came in through it</T>}>
          {through.map((device) => (
            <TickRow
              key={device.id}
              name={device.name}
              help={<T>Stays signed in unless you tick it.</T>}
              checked={also.has(device.id)}
              onChange={(on) => setAlso(flip(also, device.id, on))}
            />
          ))}
        </Section>
      )}
      <Section title={<T>Good to know</T>}>
        {off.length === 0 ? null : (
          <Row
            name={gt`${{
              machines: nameList(
                off.map(({ label }) => label),
                m,
              ),
            }}: off now`}
            help={gt`${{ name }} keeps its access there until this app reaches it, and may still get in to your other machines through it. The list shows it until then.`}
          />
        )}
        {refused.length + notSaved.length === 0 ? null : (
          <Row
            name={nameList([...refused.map(({ label }) => label), ...notSaved], m)}
            help={<T>This app can't sign anyone out there. Do it on that machine itself.</T>}
          />
        )}
        <Row
          name={<T>What stays</T>}
          help={
            <T>
              Work it already started keeps running. Files it copied and accounts signed in on it,
              such as Claude or GitHub, are not signed out: do that with the account itself.
            </T>
          }
        />
      </Section>
    </SubScreen>
  );
}

function sayNotMarked(name: string, m: M) {
  toastManager.add({
    type: "error",
    title: m(msg("Your other devices don't know")),
    description: m(
      msg`There was no room to note that ${{ name }} was removed. It is signed out, but your other devices still count it as yours. Remove it on each of them too.`,
    ),
  });
}

/** A removal under way: this device's own, or one another device started. */
export function OpenRemovalScreen({ id }: { readonly id: string }) {
  const gt = useGT();
  const m = useMessages();
  const { go, openScreen } = useSettingsWindowLocation();
  const own = useAtomValue(removalStore.atom).find((removal) => removal.id === id);
  const shared = useAtomValue(sharedRemovalsAtom).find((removal) => removal.id === id);
  const { rows } = useAtomValue(machineListAtom);
  const takenBack = useAtomValue(takenBackAtom);
  const removal = own ?? shared;
  if (removal === undefined) {
    return <SubScreen title={gt`Removed`} help={<T>Every machine signed it out.</T>} />;
  }
  const target = removal.environmentId;
  const inList = rows.some((row) => row.type === "computer" && row.environmentId === target);
  const isTakenBack = own !== undefined && takenBack.has(own.id);
  const answer = (isMine: boolean) => {
    if (!answerTakenBack(id, isMine)) sayNotMarked(removal.name, m);
    go({ page: "machines-list" });
  };
  const stop = (
    <ButtonControl
      onClick={() => {
        stopRemoval(id);
        go({ page: "machines-list" });
      }}
    >
      <T>Stop removing</T>
    </ButtonControl>
  );
  return (
    <SubScreen
      title={gt`Removing ${{ name: removal.name }}`}
      help={
        isTakenBack ? (
          gt`${{ name: removal.name }} was added again on another device. Is that right? If you did not do that, keep it removed. Until you answer, it counts as removed here.`
        ) : (
          <T>
            Until every machine has signed it out, it may still get in to your other machines
            through the ones below. Nothing links it again by itself meanwhile.
          </T>
        )
      }
      footer={
        isTakenBack ? (
          <>
            <Button size="sm" onClick={() => answer(false)}>
              <T>Keep it removed</T>
            </Button>
            <ButtonControl onClick={() => answer(true)}>
              <T>Yes, it's mine</T>
            </ButtonControl>
          </>
        ) : (
          <>
            {own !== undefined ? (
              <ButtonControl onClick={() => void finishRemovals()}>
                <T>Try again now</T>
              </ButtonControl>
            ) : target !== null && inList ? (
              <ButtonControl onClick={() => openScreen("remove", target)}>
                <T>Finish it here</T>
              </ButtonControl>
            ) : null}
            {stop}
          </>
        )
      }
    >
      {isTakenBack && removalGoesOn(own, true).length === 0 ? null : (
        <OpenRemovalScreenBody removal={removal} />
      )}
      {own === undefined ? (
        <Row
          name={<T>Started on another of your devices</T>}
          help={
            inList ? (
              <T>That device finishes it, or you can from here. Stop it if that device is gone.</T>
            ) : (
              <T>
                That device finishes it when it reaches the machines above. Stop it if that device
                is gone, or to add this machine again.
              </T>
            )
          }
        />
      ) : null}
    </SubScreen>
  );
}
