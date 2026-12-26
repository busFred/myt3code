import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type M, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { CloudEnvironmentConnectRows } from "~/components/cloud/CloudEnvironmentConnectList";
import { AddEnvironmentDialog } from "~/components/settings/AddEnvironmentDialog";
import { parseRemotePairingFields } from "~/components/settings/ConnectionsSettings.logic";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { environmentCatalog } from "~/connection/catalog";
import { connectPairing as connectPairingAtom } from "~/connection/onboarding";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { CodeCard } from "./CodeCard";
import { linkMachinesAtom, takeBack } from "./machinesState";
import { isBeingRemoved } from "./removing";
import { usePairingCode } from "./usePairingCode";

const APP_DOWNLOAD_URL = "https://github.com/busFred/myt3code/releases";

export function AddMachineScreen() {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  return (
    <SubScreen
      title={gt`Add a machine or phone`}
      help={<T>One code, once. Then it has your machines, and they have it.</T>}
    >
      <Section title={<T>A phone or tablet</T>}>
        <Row
          name={<T>Phone app</T>}
          help={<T>Shows one code for each of your machines, one after the other.</T>}
          control={
            <ButtonControl onClick={() => openScreen("phone")}>
              <T>Start</T>
            </ButtonControl>
          }
        />
      </Section>
      <EnterCode />
      <ShowCode />
      {hasCloudPublicConfig() ? <FromConnect /> : null}
    </SubScreen>
  );
}

/** Machines on the user's T3 Connect account that this app has not added. */
function FromConnect() {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (
    <Section title={<T>From your T3 Connect account</T>}>
      <CloudEnvironmentConnectRows
        primaryEnvironmentId={primaryEnvironmentId}
        savedEnvironments={environments}
        empty={<Row name={<T>Nothing to add</T>} help={<T>All of them are in your list.</T>} />}
      />
    </Section>
  );
}

function readCode(host: string, pairingCode: string, m: M) {
  try {
    return { error: null, fields: parseRemotePairingFields({ host, pairingCode }, m) };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Adds the computer whose code is typed here, then goes on to link it. */
function EnterCode() {
  const gt = useGT();
  const m = useMessages();
  const { openScreen } = useSettingsWindowLocation();
  const { environments } = useEnvironments();
  const pair = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const forget = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ssh, setSsh] = useState(false);
  const [sshError, setSshError] = useState<string | null>(null);

  const add = async () => {
    const input = readCode(host, code, m);
    if (input.error !== null) return setError(input.error);
    setBusy(true);
    setError(null);
    const result = await pair(input.fields);
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? (thrownErrorMessage(cause, m) ?? cause.message)
          : gt`Could not add it.`,
      );
      return;
    }
    const added: EnvironmentId = result.value;
    if (isBeingRemoved(added)) {
      await forget(added);
      setError(
        gt`This machine is still being removed from others. Open that in the list and stop it, then add it again.`,
      );
      return;
    }
    takeBack([added]);
    openScreen("confirm", added);
  };
  return (
    <Section title={<T>A computer</T>}>
      <Row
        name={<T>Install T3 Code on it</T>}
        control={
          <ButtonControl
            render={<a href={APP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
          >
            <T>Download</T>
          </ButtonControl>
        }
      />
      <Row
        wide
        name={<T>Enter its code here</T>}
        help={
          error ?? (
            <T>There, open Settings, Machines, Add. Paste its link, or type address and code.</T>
          )
        }
        control={
          <form
            className="flex w-full flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && host.trim() !== "") void add();
            }}
          >
            <Input
              size="sm"
              className="min-w-40 flex-2"
              aria-label={gt`Link or address`}
              placeholder={gt`Link or address`}
              value={host}
              onChange={(event) => setHost(event.currentTarget.value)}
            />
            <Input
              size="sm"
              className="min-w-32 flex-1"
              aria-label={gt`Code`}
              placeholder={gt`Code`}
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
            />
            <Button type="submit" size="sm" disabled={busy || host.trim() === ""}>
              {busy ? gt`Adding…` : gt({ context: "verb, add a machine" })`Add`}
            </Button>
          </form>
        }
      />
      {window.desktopBridge === undefined ? null : (
        <Row
          name={<T>A server over SSH</T>}
          help={<T>T3 Code installs itself there.</T>}
          control={
            <>
              <ButtonControl onClick={() => setSsh(true)}>
                <T>Set up</T>
              </ButtonControl>
              {ssh ? (
                <AddEnvironmentDialog
                  open
                  routeTarget={null}
                  error={sshError}
                  savedEnvironments={environments}
                  onOpenChange={(open) => {
                    if (open) return;
                    setSsh(false);
                    setSshError(null);
                  }}
                  onErrorChange={setSshError}
                />
              ) : null}
            </>
          }
        />
      )}
    </Section>
  );
}

/** The other way round: this machine's code, for the new computer's own Add screen. */
function ShowCode() {
  const gt = useGT();
  const machines = useAtomValue(linkMachinesAtom);
  const local = useAtomValue(localEnvironmentIdAtom);
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(environments, AuthAccessWriteScope);
  const [shown, setShown] = useState(false);
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const usable = machines.filter(
    (machine) => machine.online && writable.has(machine.environmentId),
  );
  const chosen = usable.find((machine) => machine.environmentId === (picked ?? local)) ?? usable[0];
  const pairing = usePairingCode(
    shown ? (chosen?.environmentId ?? null) : null,
    gt`Added computer`,
  );
  return (
    <Section title={<T>Or start on the new computer</T>}>
      <Row
        name={<T>Show a code of</T>}
        help={<T>Type it into the new computer's Add screen, which then links your machines.</T>}
        control={
          <>
            <SelectControl
              value={chosen?.environmentId ?? null}
              options={usable.map((machine) => ({
                value: machine.environmentId,
                label: machine.label,
              }))}
              onChange={setPicked}
            />
            {shown ? null : (
              <ButtonControl disabled={chosen === undefined} onClick={() => setShown(true)}>
                <T>Show</T>
              </ButtonControl>
            )}
          </>
        }
      />
      {shown && chosen !== undefined ? (
        <CodeCard pairing={pairing} url={chosen.urls[0] ?? chosen.allUrls[0]} />
      ) : null}
    </Section>
  );
}
