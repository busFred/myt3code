import { useAtomValue } from "@effect/atom-react";
import { isNeverExpiring } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";

import { formatAccessTimestamp } from "~/components/settings/ConnectionsSettings.logic";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import type { MachineClient, MachineList } from "./machineList";
import { machineListAtom } from "./machinesState";
import { saidStore } from "./machinesStore";

const NOT_ONE = "none";

export const findClient = (list: MachineList, id: string): MachineClient | undefined =>
  list.rows
    .flatMap((row) =>
      row.type === "client" ? [row.device] : row.clients.map(({ device }) => device),
    )
    .find((device) => device.id === id);

/** A phone, a browser, or anything else that signed in and is not known to be a computer's. */
export function ClientScreen({ id }: { readonly id: string }) {
  const gt = useGT();
  const list = useAtomValue(machineListAtom);
  const said = useAtomValue(saidStore.atom);
  const { openScreen } = useSettingsWindowLocation();
  const { environments } = useEnvironments();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const device = findClient(list, id);
  if (device === undefined) {
    return <SubScreen title={gt`Device`} help={<T>It is no longer signed in.</T>} />;
  }
  const labelOf = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ?? "";
  const computers = list.rows.flatMap((row) => (row.type === "computer" ? [row] : []));
  const missing = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      !device.places.some((place) => place.environmentId === environment.environmentId),
  );
  return (
    <SubScreen title={device.name}>
      <Section title={<T>Signed in to</T>}>
        {device.places.map(({ environmentId, session, limited }) => (
          <Row
            key={`${environmentId}:${session?.sessionId ?? ""}`}
            name={labelOf(environmentId)}
            help={[
              session === null
                ? gt`Approved through T3 Connect`
                : session.lastConnectedAt === null
                  ? gt`Not used yet`
                  : session.connected
                    ? gt`Connected now`
                    : gt`Last used ${{ when: formatAccessTimestamp(DateTime.formatIso(session.lastConnectedAt), timestampFormat) }}`,
              ...(limited ? [gt`limited`] : []),
              ...(session === null || isNeverExpiring(session.expiresAt)
                ? []
                : [
                    gt`ends ${{ when: formatAccessTimestamp(DateTime.formatIso(session.expiresAt), timestampFormat) }}`,
                  ]),
            ].join(" · ")}
          />
        ))}
      </Section>
      <Section title={<T>This device</T>}>
        {device.phone && missing.length > 0 ? (
          <Row
            name={<T>Add your other machines to it</T>}
            help={<T>One code for each machine, one after the other.</T>}
            control={
              <ButtonControl onClick={() => openScreen("phone", device.id)}>
                <T>Continue</T>
              </ButtonControl>
            }
          />
        ) : null}
        {device.phone ? null : (
          <Row
            name={<T>This is on</T>}
            help={<T>Shows it under that computer. It changes nothing else.</T>}
            control={
              <SelectControl
                value={said[device.id] ?? NOT_ONE}
                options={[
                  { value: NOT_ONE, label: gt`No computer in the list` },
                  ...computers.map((row) => ({ value: row.environmentId, label: row.name })),
                ]}
                onChange={(value) =>
                  saidStore.update(({ [device.id]: _old, ...others }) => {
                    const computer = computers.find((row) => row.environmentId === value);
                    return computer === undefined
                      ? others
                      : { ...others, [device.id]: computer.environmentId };
                  })
                }
              />
            }
          />
        )}
        <Row
          name={<T>Remove it</T>}
          help={
            device.thisClient ? (
              <T>You are using it. Remove it from another device.</T>
            ) : (
              <T>Signs it out everywhere, for example when you lose it.</T>
            )
          }
          control={
            <ButtonControl
              variant="destructive-outline"
              disabled={device.thisClient}
              onClick={() => openScreen("remove-client", device.id)}
            >
              <T>Remove</T>
            </ButtonControl>
          }
        />
      </Section>
    </SubScreen>
  );
}
