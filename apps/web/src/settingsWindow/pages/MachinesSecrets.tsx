import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { SecretProviderConfig } from "@t3tools/contracts/settings";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { OnePasswordIcon } from "~/components/Icons";
import { SecretProviderDialog } from "~/components/settings/SecretProviderDialog";
import { classifySecretProvider } from "~/components/settings/SecretProviderDialog.logic";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl } from "../ui/controls";
import { AddButton } from "../ui/AddButton";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

/** Password managers are kept per machine: each reads them with its own sign-in there. */
export default function MachinesSecrets() {
  const gt = useGT();
  const { screen, go } = useSettingsWindowLocation();
  const { environments } = useEnvironments();
  const machines = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.secretProviderSettings === true,
  );
  const machine =
    machines.find((environment) => environment.environmentId === screen?.item) ?? machines[0];
  const [dialog, setDialog] = useState<"add" | SecretProviderId | null>(null);
  const canWrite = useEnvironmentScope(machine?.environmentId ?? null, AuthProvidersManageScope);
  return (
    <Page
      id="machines-secrets"
      action={
        <AddButton
          label={gt`Add a password manager`}
          disabled={machine === undefined || !canWrite}
          onClick={() => setDialog("add")}
        />
      }
    >
      <Section
        id="secrets-managers"
        ofOneMachine
        action={
          machines.length < 2 || machine === undefined ? undefined : (
            <SelectControl
              label={gt`Machine`}
              value={machine.environmentId}
              options={machines.map((environment) => ({
                value: environment.environmentId,
                label: environment.label,
              }))}
              onChange={(item) =>
                go({ page: "machines-secrets", screens: [{ name: "machine", item }] })
              }
            />
          )
        }
      >
        {machine === undefined ? (
          <Row name={<T>No machine is connected</T>} />
        ) : (
          <Managers
            key={machine.environmentId}
            machine={machine}
            canWrite={canWrite}
            dialog={dialog}
            onDialog={setDialog}
          />
        )}
      </Section>
    </Page>
  );
}

function Managers({
  machine,
  canWrite,
  dialog,
  onDialog,
}: {
  readonly machine: EnvironmentPresentation;
  readonly canWrite: boolean;
  readonly dialog: "add" | SecretProviderId | null;
  readonly onDialog: (dialog: "add" | SecretProviderId | null) => void;
}) {
  const gt = useGT();
  const { environmentId } = machine;
  const update = useUpdateEnvironmentSettings(environmentId);
  const providers = machine.serverConfig?.settings.secretProviders ?? {};
  const entries = Object.entries(providers) as Array<[SecretProviderId, SecretProviderConfig]>;
  const remove = async (id: SecretProviderId, name: string) => {
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ name }}?
Agent settings that read a secret from it lose that value.`,
      { variant: "destructive" },
    );
    if (confirmed === true) update({ secretProviders: { [id]: null } });
  };
  const existing = entries.find(([id]) => id === dialog);
  return (
    <>
      {entries.length === 0 ? (
        <Row
          id="secret-providers"
          name={<T>None yet</T>}
          help={<T>Add 1Password to use saved secrets in agent settings.</T>}
        />
      ) : null}
      {entries.map(([id, config]) => {
        const known = classifySecretProvider(config).kind === "one_password";
        return (
          <Row
            key={id}
            name={
              <span className="flex items-center gap-2">
                {known ? <OnePasswordIcon className="size-4.5 shrink-0" aria-hidden /> : null}
                {config.label}
              </span>
            }
            help={known ? "1Password" : gt`This version of T3 Code does not know this kind.`}
            control={
              canWrite ? (
                <>
                  {known ? (
                    <ButtonControl onClick={() => onDialog(id)}>
                      <T>Edit</T>
                    </ButtonControl>
                  ) : null}
                  <ButtonControl
                    variant="destructive-outline"
                    onClick={() => void remove(id, config.label)}
                  >
                    <T>Remove</T>
                  </ButtonControl>
                </>
              ) : undefined
            }
          />
        );
      })}
      {dialog !== null && canWrite && (dialog === "add" || existing !== undefined) ? (
        <SecretProviderDialog
          onClose={() => onDialog(null)}
          environmentId={environmentId}
          environmentLabel={machine.label}
          existingIds={new Set(Object.keys(providers))}
          {...(existing === undefined
            ? {}
            : { existing: { id: existing[0], config: existing[1] } })}
        />
      ) : null}
    </>
  );
}
