import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { MOBILE_APP_STORES } from "~/components/settings/MobileAppSettingsRow";
import { Button } from "~/components/ui/button";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { findClient } from "./ClientScreen";
import { CodeCard } from "./CodeCard";
import { linkMachinesAtom, machineListAtom, machineSourcesAtom } from "./machinesState";
import { phoneSignInSince, phoneSteps } from "./phoneSetup";
import { removingAtom } from "./removing";
import { usePairingCode } from "./usePairingCode";

/**
 * One code per machine, one after the other: the phone app knows no list, and it signs in to each
 * machine with the same key. `client` goes on with a phone that has some already.
 */
export function PhoneScreen({ client }: { readonly client?: string | undefined }) {
  const gt = useGT();
  const { go } = useSettingsWindowLocation();
  const list = useAtomValue(machineListAtom);
  const removing = useAtomValue(removingAtom);
  const addresses = useAtomValue(linkMachinesAtom);
  const limited = new Set(
    addresses.flatMap((machine) => (machine.limited ? [machine.environmentId] : [])),
  );
  const sources = useAtomValue(machineSourcesAtom).filter(
    ({ environmentId }) => !removing.has(environmentId) && !limited.has(environmentId),
  );
  const [startKey] = useState(() =>
    client === undefined ? null : (findClient(list, client)?.key ?? null),
  );
  const [foundKey, setFoundKey] = useState<string | null>(null);
  const [passed, setPassed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [skipped, setSkipped] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const key = startKey ?? foundKey;
  const steps = phoneSteps({ sources, key, passed });
  const current = steps.find(({ step }) => step === "next")?.source ?? null;
  const pairing = usePairingCode(current?.environmentId ?? null);
  const signedIn =
    current === null || pairing.state.status !== "ready"
      ? null
      : phoneSignInSince(current, pairing.state.code.expiresAt);
  // The machine's own list says the code was used, so the next one comes up by itself.
  if (current !== null && signedIn !== null) {
    if (key === null) setFoundKey(signedIn.proofKeyThumbprint ?? null);
    setPassed(new Set(passed).add(current.environmentId));
  }
  const done = steps.filter(({ step }) => step === "done").length;
  const urls = addresses.find((machine) => machine.environmentId === current?.environmentId);
  return (
    <SubScreen
      title={gt`Add a phone or tablet`}
      help={
        current === null
          ? gt`Done: it has every machine that is on.`
          : gt`Machine ${{ number: Math.min(done + 1, steps.length) }} of ${{ all: steps.length }}: ${{ name: current.label }}. In the phone app, add a machine and scan.`
      }
      footer={
        current === null ? (
          <Button size="sm" onClick={() => go({ page: "machines-list" })}>
            <T>Done</T>
          </Button>
        ) : (
          <>
            <ButtonControl
              onClick={() => {
                setPassed(new Set(passed).add(current.environmentId));
                setSkipped(new Set(skipped).add(current.environmentId));
              }}
            >
              <T>Skip this machine</T>
            </ButtonControl>
            <ButtonControl onClick={() => go({ page: "machines-list" })}>
              <T>Stop here</T>
            </ButtonControl>
          </>
        )
      }
    >
      {current === null ? null : (
        <Section>
          <CodeCard
            key={current.environmentId}
            pairing={pairing}
            url={urls?.urls[0] ?? urls?.allUrls[0]}
          />
        </Section>
      )}
      {done === 0 && client === undefined ? (
        <Section title={<T>Get the app</T>}>
          <Row
            name={<T>T3 Code for phones</T>}
            help={<T>Free, from the store.</T>}
            control={MOBILE_APP_STORES.map(({ store, url }) => (
              <ButtonControl
                key={store}
                render={<a href={url} target="_blank" rel="noreferrer noopener" />}
              >
                {store}
              </ButtonControl>
            ))}
          />
        </Section>
      ) : null}
      <Section title={<T>Your machines</T>}>
        {steps.map(({ source, step }) => (
          <Row
            key={source.environmentId}
            name={source.label}
            help={
              skipped.has(source.environmentId)
                ? gt`Skipped`
                : step === "done"
                  ? gt`Signed in`
                  : step === "next"
                    ? gt`Now`
                    : step === "off"
                      ? gt`Off. Open the phone in the list later to add it.`
                      : gt`Next`
            }
          />
        ))}
      </Section>
    </SubScreen>
  );
}
