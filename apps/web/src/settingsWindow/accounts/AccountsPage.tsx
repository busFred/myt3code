import type { EnvironmentId } from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import * as Duration from "effect/Duration";
import { part, plural, T, useGT, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { deriveProviderModelsForDisplay } from "~/components/settings/ProviderInstanceCard";
import { durationToSeconds } from "~/components/settings/SettingsPanels.logic";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { ensureLocalApi } from "~/localApi";
import { useClientSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useManagedPolicy } from "~/state/managedPolicy";
import { textGeneratorBrand, textGeneratorDisplayName } from "~/textGenerators";
import { readCustomModelEntries } from "@t3tools/shared/model";

import { useSettingsWindowLocation } from "../location";
import { AddButton } from "../ui/AddButton";
import { ButtonControl, NumberControl, SelectControl } from "../ui/controls";
import { ListRow } from "../ui/ListRow";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { accountScreen, screenItem } from "./accountRef";
import { AccountIcon, accountName } from "./AccountIcon";
import type { AccountRow } from "./accountRows";
import { modelsInPicker, readModelList } from "./modelLists";
import { useAccountsOnMachine } from "./useAccount";
import { useAccountMachine } from "./useAccountMachine";
import { accountConfig } from "./useAccountOnMachines";

export function AccountsPage() {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { machines, machine, pick } = useAccountMachine();
  if (machine === null) {
    return (
      <Page id="agents-accounts">
        <p className="mt-4 text-sm text-muted-foreground">
          <T>Not connected to a machine.</T>
        </p>
      </Page>
    );
  }
  const { environmentId, label } = machine;
  return (
    <Page
      id="agents-accounts"
      action={
        <AddButton
          label={gt`Add an account or agent`}
          onClick={() => openScreen("add", screenItem(environmentId))}
        />
      }
    >
      <Section
        title={machines.length > 1 ? gt`Agents on` : gt`Agents`}
        action={
          machines.length > 1 ? (
            <SelectControl
              label={gt`Machine`}
              value={environmentId}
              options={machines.map((option) => ({
                value: option.environmentId,
                label: option.label,
              }))}
              onChange={pick}
            />
          ) : undefined
        }
      >
        <AccountList environmentId={environmentId} />
      </Section>
      <OtherModels
        environmentId={environmentId}
        title={machines.length > 1 ? gt`Other models on ${{ machine: label }}` : gt`Other models`}
      />
      <StatusSection />
    </Page>
  );
}

function AccountList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { openScreen } = useSettingsWindowLocation();
  const { accounts } = useAccountsOnMachine(environmentId);
  return accounts.map((account) => (
    <ListRow
      key={account.instanceId}
      icon={<AccountIcon account={account} />}
      name={<span dir="auto">{accountName(account)}</span>}
      detail={<AccountDetail environmentId={environmentId} account={account} />}
      onOpen={() => {
        const { name, item } = accountScreen(environmentId, account.instanceId);
        openScreen(name, item);
      }}
    />
  ));
}

/** What to know before opening the account: off, a problem, or how many models it offers. */
function AccountDetail({
  environmentId,
  account,
}: {
  readonly environmentId: EnvironmentId;
  readonly account: AccountRow;
}) {
  const gt = useGT();
  const { settings, providers } = useAccountsOnMachine(environmentId);
  const legacy = useClientSettings();
  const { instanceId, instance, enabled } = account;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (!enabled) return gt`Off`;
  if (provider === undefined) return gt`Checking`;
  if (!provider.installed) return gt`Not installed`;
  if (provider.auth.status === "unauthenticated") return gt`Signed out`;
  if (provider.status === "error") return gt`Not working`;
  const models = deriveProviderModelsForDisplay({
    liveModels: provider.models,
    customModels: readCustomModelEntries(accountConfig(instance).customModels),
  });
  const list = readModelList(resolveModelPreferences(settings, legacy), instanceId, models);
  const count = modelsInPicker(list, models).length;
  return gt`${plural({ count }, { one: part`${{ count }} model`, other: part`${{ count }} models` })}`;
}

function OtherModels({
  environmentId,
  title,
}: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { openScreen } = useSettingsWindowLocation();
  const { settings } = useAccountsOnMachine(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const policy = useManagedPolicy(environmentId);
  // The server drops text models while an administrator limits the agents.
  const allowsTextModels = policy?.limits?.providers?.allowedDrivers === undefined;
  const removeSource = async (id: string, name: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Remove ${{ name }}? Its address and key are deleted from this machine.`,
      { variant: "destructive" },
    );
    if (confirmed) updateSettings({ usageLimitSources: { [id]: null } });
  };
  return (
    <Section title={title}>
      {allowsTextModels ? (
        <>
          <Row
            id="text-generators"
            control={
              <ButtonControl
                aria-label={gt`Add a text model`}
                onClick={() => openScreen("text-model", screenItem(environmentId))}
              >
                <T>Add</T>
              </ButtonControl>
            }
          />
          {Object.entries(settings.textGenerators).map(([id, config]) => {
            const name = textGeneratorDisplayName(config, m);
            return (
              <ListRow
                key={id}
                icon={
                  <ProviderInstanceIcon
                    driverKind={textGeneratorBrand(config)}
                    displayName={name}
                    badgeContent="none"
                    size="compact"
                    iconClassName="size-4"
                  />
                }
                name={<span dir="auto">{name}</span>}
                detail={config.enabled ? config.baseUrl.replace(/^https?:\/\//, "") : gt`Off`}
                onOpen={() => openScreen("text-model", screenItem(environmentId, id))}
              />
            );
          })}
        </>
      ) : null}
      <Row
        id="usage-providers"
        control={
          <ButtonControl
            aria-label={gt`Add a usage source`}
            onClick={() => openScreen("usage-source", screenItem(environmentId))}
          >
            <T>Add</T>
          </ButtonControl>
        }
      />
      {Object.entries(settings.usageLimitSources).map(([id, source]) => {
        const name = source.label?.trim() || source.url;
        const kind = source.kind === "http" ? gt`Web address` : gt`CLIProxyAPI hub`;
        return (
          <Row
            key={id}
            indent
            name={<span dir="auto">{name}</span>}
            help={name === source.url ? kind : `${kind} · ${source.url}`}
            control={
              <ButtonControl
                aria-label={gt`Remove ${{ name }}`}
                onClick={() => void removeSource(id, name)}
              >
                <T>Remove</T>
              </ButtonControl>
            }
          />
        );
      })}
    </Section>
  );
}

function StatusSection() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const seconds = durationToSeconds(
    resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
  );
  return (
    <Section id="accounts-status">
      <Row
        id="provider-health-check-interval"
        control={
          <NumberControl
            value={seconds / 60}
            min={0}
            step={0.5}
            unit={gt`minutes`}
            onCommit={(minutes) =>
              // Each machine keeps its other background settings.
              updateSettings({
                providerHealthRefreshInterval: Duration.seconds(Math.round(minutes * 60)),
              })
            }
          />
        }
      />
    </Section>
  );
}
