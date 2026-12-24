import {
  type EnvironmentId,
  type ProviderInstanceId,
  resolveIdleCompaction,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { AcpSessionManagementSection } from "~/components/settings/AcpSessionManagementSection";
import { CodexManagedRuntimeFields } from "~/components/settings/CodexSetupSection";
import { readCodexSetupMode } from "~/components/settings/CodexSetupSection.logic";
import { ProviderAccentColorPicker } from "~/components/settings/ProviderAccentColorPicker";
import {
  ProviderSettingsForm,
  type ProviderSettingsFieldModel,
} from "~/components/settings/ProviderSettingsForm";
import { providerClients } from "~/components/settings/providerDriverMeta";
import {
  getProviderReinstallCommand,
  getProviderVersionAdvisoryPresentation,
  getProviderVersionLabel,
  providerAuthLabel,
} from "~/components/settings/providerStatus";
import { ensureLocalApi } from "~/localApi";
import { normalizeProviderAccentColor } from "~/providerInstances";
import { useProjects, useServerConfigs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { type SettingKind, SettingValueControl } from "../everywhere/settingKinds";
import { useDifferences } from "../everywhere/useDifferences";
import { useSettingsWindowLocation } from "../location";
import { settingDefinition } from "../registry";
import { ButtonControl, SwitchControl, TextControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { AccountLimits } from "./AccountLimits";
import { accountName } from "./AccountIcon";
import { AccountSignIn } from "./AccountSignIn";
import { screenItem } from "./accountRef";
import { idlePlaces } from "./idlePlaces";
import { ModelsInPicker } from "./ModelsInPicker";
import { ReusedRows } from "./ReusedRows";
import { type OpenAccount, useAccount } from "./useAccount";
import { accountConfig, useAccountOnMachines } from "./useAccountOnMachines";
import { type ModelListScope, useModelLists } from "./useModelLists";

const NO_FIELDS: ReadonlySet<string> = new Set();
const ANTIGRAVITY_SIGN_IN_FIELDS = new Set(["authMethod", "apiKey", "gcpProject", "gcpLocation"]);
const CLAUDE_SESSION_FIELDS = new Set(["autoCompactWindow", "idleCompaction"]);

/** Config fields with a place of their own above "Program". */
const placedFields = (driver: string): ReadonlySet<string> =>
  driver === "claudeAgent"
    ? CLAUDE_SESSION_FIELDS
    : driver === "antigravity"
      ? ANTIGRAVITY_SIGN_IN_FIELDS
      : NO_FIELDS;

export function AccountScreen({
  environmentId,
  parts: [id = ""],
}: {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const m = useMessages();
  const opened = useAccount(environmentId, id as ProviderInstanceId);
  const { account, readOnly, machineLabel } = opened;
  if (account === undefined) {
    return (
      <SubScreen title={id}>
        <p className="mt-4 text-sm text-muted-foreground">
          {gt`This account is not on ${{ machine: machineLabel }}.`}
        </p>
      </SubScreen>
    );
  }
  const open: OpenAccount = { ...opened, account, environmentId };
  const plan =
    open.provider?.auth.status === "authenticated"
      ? providerAuthLabel(open.provider.auth, m)
      : undefined;
  const place = plan
    ? gt`On ${{ machine: machineLabel }} · ${{ plan }}`
    : gt`On ${{ machine: machineLabel }}`;
  const isCodexOfT3Code =
    account.driver === "codex" && readCodexSetupMode(account.instance.config) === "managed";
  return (
    <SubScreen
      title={<span dir="auto">{accountName(account)}</span>}
      help={readOnly ? gt`${{ place }}. This connection can look, but not change anything.` : place}
    >
      <div inert={readOnly} className={readOnly ? "opacity-60" : undefined}>
        <AccountSignIn
          open={open}
          signInFields={
            account.driver === "antigravity" ? (
              <ConfigFields open={open} shows={(key) => ANTIGRAVITY_SIGN_IN_FIELDS.has(key)} />
            ) : null
          }
        />
        <AccountLimits open={open} />
        {providerClients.get(account.driver) ? <Models open={open} /> : null}
        {account.driver === "claudeAgent" ? <LongSessions open={open} /> : null}
        <InTheApp open={open} />
        <Section title={gt`Program`}>
          <Version open={open} />
          <ReusedRows>
            {isCodexOfT3Code ? (
              <CodexManagedRuntimeFields
                environmentId={environmentId}
                instanceId={account.instanceId}
                provider={open.provider}
              />
            ) : (
              <ConfigFields open={open} shows={(key) => !placedFields(account.driver).has(key)} />
            )}
          </ReusedRows>
          <VariablesRow open={open} />
        </Section>
        {open.provider?.driver === "acpRegistry" ? <AgentSessions open={open} /> : null}
        <UseIt open={open} />
      </div>
    </SubScreen>
  );
}

/** The account's own settings from its driver, worded for this window. */
function ConfigFields({
  open: { account, environmentId, locks, save },
  shows,
}: {
  readonly open: OpenAccount;
  readonly shows: (key: string) => boolean;
}) {
  const gt = useGT();
  const { driver, instance, instanceId } = account;
  const definition = providerClients.get(driver);
  if (definition === undefined) return null;
  const isOwnCommand = accountConfig(instance).source === "local";
  const words: Partial<Record<string, readonly [name: string, help?: string | undefined]>> = {
    binaryPath: [gt`Program file`, gt`Empty finds it by itself.`],
    homePath: [
      gt`Settings folder`,
      driver === "claudeAgent" ? gt`Each Claude account needs its own.` : undefined,
    ],
    shadowHomePath: [
      gt`Separate sign-in folder`,
      gt`Keeps a second account apart, but shares the rest.`,
    ],
    launchArgs: [gt`Extra start options`],
    autoCompactWindow: [
      gt`Shorten a session after`,
      gt`100,000 to 1,000,000 tokens. Empty uses Claude's own limit.`,
    ],
    authMethod: [gt`Signed in with`],
    source: [gt`Comes from`],
    agentId: [gt`Name in the public agent list`],
    commandPath: isOwnCommand
      ? [gt`Program`, gt`Name or path on this machine.`]
      : [gt`Program file`, gt`Empty uses the one from the list.`],
    authMethodId: [
      gt`Way to sign in`,
      gt`Its short id. Empty takes the first one the agent offers.`,
    ],
  };
  const adaptField = (field: ProviderSettingsFieldModel) => {
    if (!shows(field.key)) return null;
    const own = words[field.key];
    if (own === undefined) return field;
    return {
      ...field,
      label: own[0],
      description: own[1],
      ...(field.key === "source"
        ? {
            options: [
              { value: "registry", label: gt`The public agent list` },
              { value: "local", label: gt`My own command` },
            ],
          }
        : {}),
    };
  };
  return (
    <ProviderSettingsForm
      definition={definition}
      value={instance.config}
      idPrefix={`account-${instanceId}`}
      variant="settings"
      environmentId={environmentId}
      managed={locks && { keys: locks.configKeys, reason: locks.reason }}
      adaptField={adaptField}
      onChange={(config) => {
        const { config: _replaced, ...rest } = instance;
        void save(config === undefined ? rest : { ...rest, config });
      }}
    />
  );
}

function Models({ open: { account, environmentId } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { instanceId, driver } = account;
  const [scope, setScope] = useState<ModelListScope>(null);
  const lists = useModelLists(instanceId, driver);
  const openModel = (at: ModelListScope, ...slug: ReadonlyArray<string>) =>
    openScreen("model", screenItem(environmentId, instanceId, at ?? "", ...slug));
  const deleteCustomModel = async (at: ModelListScope, slug: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Delete ${{ model: slug }}? You added it by name, so it is not kept outside the picker.`,
      { variant: "destructive" },
    );
    if (confirmed) void lists.removeCustomModel(at, slug);
  };
  return (
    <Section title={gt`Models in the picker`}>
      <ModelsInPicker
        machines={lists.machines}
        everywhere={lists.everywhere}
        own={lists.own}
        scope={scope}
        onScopeChange={setScope}
        onSave={(at, edit) => void lists.save(at, edit)}
        onUseEverywhereList={(machine) => void lists.matchEverywhere(machine)}
        onEditCustomModel={openModel}
        onRemoveCustomModel={(at, slug) => void deleteCustomModel(at, slug)}
      />
      {driver === "antigravity" ? null : (
        <div className="mt-3">
          <ButtonControl onClick={() => openModel(scope)}>
            <T>Add a model by name</T>
          </ButtonControl>
        </div>
      )}
    </Section>
  );
}

function LongSessions({ open }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const m = useMessages();
  const { account } = open;
  const { targets, editConfig } = useAccountOnMachines(account.instanceId, account.driver);
  const configs = useServerConfigs();
  const hereId = usePrimaryEnvironmentId();
  const places = idlePlaces(
    targets.flatMap(({ environmentId, label }) => {
      const settings = configs.get(environmentId)?.settings;
      return settings === undefined
        ? []
        : [{ id: environmentId, label, mode: resolveIdleCompaction(settings, account.instanceId) }];
    }),
    hereId,
  );
  const save = (ids: ReadonlyArray<EnvironmentId>, mode: Schema.Json | undefined) =>
    void editConfig(ids, "idleCompaction", () => mode);
  const setEverywhere = (mode: Schema.Json) =>
    save(
      places.machines.filter(({ value }) => value === undefined).map(({ id }) => id),
      mode,
    );
  const kind: SettingKind = {
    kind: "choice",
    options: [
      { value: "onReturn", label: gt`When you return` },
      { value: "beforeCacheExpires", label: gt`Before the cache expires` },
      { value: "off", label: gt`Never` },
    ],
  };
  const { more, note } = useDifferences({
    name: m(settingDefinition("compact-idle-threads").name),
    kind,
    places,
    of: "machine",
    onChange: (scope, mode) => {
      if (scope.kind === "machine") save([scope.id as EnvironmentId], mode ?? places.everywhere);
    },
  });
  return (
    <Section id="account-sessions">
      <ReusedRows>
        <ConfigFields open={open} shows={(key) => key === "autoCompactWindow"} />
      </ReusedRows>
      <Row
        id="compact-idle-threads"
        control={
          <SettingValueControl kind={kind} value={places.everywhere} onChange={setEverywhere} />
        }
        more={more}
        note={note}
      />
    </Section>
  );
}

function InTheApp({ open: { account, save } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { instance, driver } = account;
  return (
    <Section title={gt`In the app`}>
      <Row
        name={gt`Name`}
        control={
          <TextControl
            dir="auto"
            spellCheck={false}
            value={instance.displayName ?? ""}
            placeholder={providerClients.get(driver)?.label ?? driver}
            onCommit={(value) => {
              const { displayName: _replaced, ...rest } = instance;
              const displayName = value.trim();
              void save(displayName === "" ? rest : { ...rest, displayName });
            }}
          />
        }
      />
      <Row
        name={gt`Color`}
        help={gt`A marker in the model picker.`}
        control={
          <ProviderAccentColorPicker
            layout="inline"
            displayName={accountName(account)}
            value={normalizeProviderAccentColor(instance.accentColor)}
            onCommit={(value) => {
              const { accentColor: _replaced, ...rest } = instance;
              const accentColor = normalizeProviderAccentColor(value);
              void save(accentColor ? { ...rest, accentColor } : rest);
            }}
          />
        }
      />
    </Section>
  );
}

function Version({
  open: { provider, account, checking, updating, check, update },
}: {
  readonly open: OpenAccount;
}) {
  const gt = useGT();
  const m = useMessages();
  const advice = getProviderVersionAdvisoryPresentation(
    provider?.versionAdvisory,
    provider?.compatibilityAdvisory,
    account.enabled,
    m,
  );
  const reinstall =
    account.enabled && advice === null && getProviderReinstallCommand(provider) !== null;
  const canUpdate =
    account.enabled &&
    (reinstall ||
      (advice !== null &&
        (advice.targetVersion === null
          ? provider?.versionAdvisory?.canUpdate === true
          : provider?.versionAdvisory?.canInstallVersion === true)));
  const version = getProviderVersionLabel(provider?.version);
  const state = provider?.updateState;
  const problem =
    !updating && (state?.status === "failed" || state?.status === "unchanged")
      ? state.message
      : null;
  const help = updating
    ? gt`Updating`
    : reinstall
      ? gt`Some of its files are missing. Reinstall it.`
      : advice !== null
        ? [version, advice.detail].filter(Boolean).join(". ")
        : version === null
          ? provider?.installed === false
            ? gt`Not installed`
            : gt`Unknown`
          : provider?.versionAdvisory?.status === "current"
            ? gt`${{ version }}, up to date`
            : version;
  return (
    <Row
      name={gt`Version`}
      help={help}
      control={
        <>
          {canUpdate ? (
            <ButtonControl
              disabled={updating}
              onClick={() => void update(advice?.targetVersion ?? undefined)}
            >
              {reinstall ? gt`Reinstall` : gt`Update`}
            </ButtonControl>
          ) : null}
          <ButtonControl disabled={checking || updating} onClick={() => void check()}>
            {checking ? gt`Checking` : gt`Check`}
          </ButtonControl>
        </>
      }
      note={
        problem ? (
          <span className="text-warning">{problem}</span>
        ) : advice?.updateCommand && !canUpdate ? (
          <span className="text-muted-foreground">
            {gt`Update it in a terminal with:`} <code>{advice.updateCommand}</code>
          </span>
        ) : undefined
      }
    />
  );
}

function VariablesRow({ open: { account, environmentId } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  return (
    <Row
      name={gt`Variables`}
      help={gt`Keys and addresses for this agent only.`}
      control={
        <ButtonControl
          aria-label={gt`Edit variables`}
          onClick={() => openScreen("variables", screenItem(environmentId, account.instanceId))}
        >
          <T>Edit</T>
        </ButtonControl>
      }
    />
  );
}

function AgentSessions({
  open: { account, provider, environmentId, readOnly },
}: {
  readonly open: OpenAccount;
}) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  // The reused part draws nothing for an agent that offers none of these.
  const offersSomething =
    provider?.nativeSessions?.canList === true ||
    provider?.configurableProviders === true ||
    (provider?.auth.canLogout === true && !provider.setup?.canAuthenticate);
  if (provider === undefined || !offersSomething) return null;
  return (
    <Section title={gt`Sessions of this agent`}>
      <ReusedRows>
        <AcpSessionManagementSection
          environmentId={environmentId}
          instanceId={account.instanceId}
          provider={provider}
          projects={projects}
          readOnly={readOnly}
        />
      </ReusedRows>
    </Section>
  );
}

function UseIt({ open: { account, machineLabel, save, remove } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const { instance, enabled, isDefault, driver } = account;
  const name = accountName(account);
  // Claude and Codex always have a first account, which can only go back to how it was.
  const staysListed = isDefault && (driver === "claudeAgent" || driver === "codex");
  const leave = async () => {
    const removed = await remove(
      staysListed
        ? gt`Reset ${{ name }} on ${{ machine: machineLabel }}? This also deletes its variables and the models you added by name.`
        : gt`Remove ${{ name }} from T3 Code? Its settings here are deleted. The account itself stays as it is.`,
    );
    if (removed && !staysListed) back();
  };
  return (
    <Section title={gt`Use it`}>
      <Row
        name={gt`Use ${{ name }} in T3 Code`}
        control={
          <SwitchControl
            checked={enabled}
            disabled={driver === "grok"}
            onChange={(checked) => {
              const config = accountConfig(instance);
              void save({
                ...instance,
                enabled: checked,
                // Older settings keep the switch in here too, and "off" in either place wins.
                ...("enabled" in config ? { config: { ...config, enabled: checked } } : {}),
              });
            }}
          />
        }
      />
      <Row
        name={staysListed ? gt`Back to the standard settings` : gt`Remove from T3 Code`}
        help={
          staysListed
            ? gt`Also deletes its variables and the models you added by name. You stay signed in.`
            : driver === "acpRegistry"
              ? gt`The agent itself stays installed.`
              : gt`Your ${{ agent: providerClients.get(driver)?.label ?? driver }} account stays as it is.`
        }
        control={
          <ButtonControl variant="destructive-outline" onClick={() => void leave()}>
            {staysListed ? gt`Reset` : gt`Remove`}
          </ButtonControl>
        }
      />
    </Section>
  );
}
