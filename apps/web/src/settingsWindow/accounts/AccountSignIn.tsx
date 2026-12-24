import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { CodexSetupSection } from "~/components/settings/CodexSetupSection";
import { readCodexSetupMode } from "~/components/settings/CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "~/components/settings/ProviderAuthenticationSection";
import {
  nextProviderEnvironmentWithFieldSecret,
  nextProviderEnvironmentWithFieldValue,
  ProviderAuthEmail,
  ProviderEnvironmentFieldRow,
  providerEnvironmentWithoutNames,
  readProviderEnvironmentVariable,
} from "~/components/settings/ProviderInstanceCard";
import {
  ProviderSetupSection,
  readAntigravityAuthMethod,
} from "~/components/settings/ProviderSetupSection";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { getProviderStatusKey, getProviderSummary } from "~/components/settings/providerStatus";
import { useSecretSources } from "~/components/settings/SecretSourceInput";

import { SelectControl, ValueText } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { accountName } from "./AccountIcon";
import { ReusedRows } from "./ReusedRows";
import type { OpenAccount } from "./useAccount";
import { accountConfig } from "./useAccountOnMachines";

export function AccountSignIn({
  open,
  signInFields,
}: {
  readonly open: OpenAccount;
  /** The agent's own choice of how to sign in, above the sign-in itself. */
  readonly signInFields: ReactNode;
}) {
  const gt = useGT();
  return (
    <Section title={gt`Account`}>
      <Problem open={open} />
      <ReusedRows>
        {signInFields}
        {open.account.driver === "codex" ? <CodexSignInChoice open={open} /> : null}
        <KeyRows open={open} />
        <SignIn open={open} />
      </ReusedRows>
    </Section>
  );
}

/** Only when something is wrong; a working account needs no status. */
function Problem({ open: { account, provider } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const m = useMessages();
  const state = getProviderStatusKey(provider && { ...provider, enabled: account.enabled });
  if (provider === undefined || (state !== "warning" && state !== "error")) return null;
  const { headline, detail } = getProviderSummary(provider, m);
  return (
    <Row
      name={gt`Problem`}
      note={
        <span className={state === "error" ? "text-destructive-foreground" : "text-warning"}>
          {detail ?? headline}
        </span>
      }
    />
  );
}

function CodexSignInChoice({ open: { account, locks, save } }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { instance } = account;
  return (
    <Row
      name={gt`Sign in with`}
      help={gt`With a ChatGPT account, T3 Code also installs Codex.`}
      control={
        <SelectControl
          value={readCodexSetupMode(instance.config)}
          disabled={locks?.configKeys.has("setupMode") === true}
          options={[
            { value: "managed", label: gt`ChatGPT account` },
            { value: "existing", label: gt`The Codex command's own sign-in` },
          ]}
          onChange={(setupMode) =>
            void save({
              ...instance,
              enabled: true,
              config: { ...accountConfig(instance), enabled: true, setupMode },
            })
          }
        />
      }
    />
  );
}

/** Keys an agent asks for by name, such as an API key. A saved one is never shown again. */
function KeyRows({
  open: { account, environmentId, locks, save },
}: {
  readonly open: OpenAccount;
}) {
  const { instance, instanceId, driver } = account;
  const secretSources = useSecretSources(environmentId);
  const fields = providerClients.get(driver)?.environmentFields ?? [];
  const saveEnvironment = (environment: NonNullable<typeof instance.environment>) => {
    const { environment: _replaced, ...rest } = instance;
    void save(environment.length > 0 ? { ...rest, environment } : rest);
  };
  return fields.map((field) => (
    <ProviderEnvironmentFieldRow
      key={field.name}
      field={field}
      variable={readProviderEnvironmentVariable(instance.environment, field.name)}
      idPrefix={`account-${instanceId}`}
      environmentId={environmentId}
      secretSources={secretSources}
      managedReason={
        locks?.wholeEnvironment || locks?.environmentNames.has(field.name)
          ? locks.reason
          : undefined
      }
      onCommit={(changed, value) =>
        saveEnvironment(nextProviderEnvironmentWithFieldValue(instance.environment, changed, value))
      }
      onSecretChange={(changed, secret) =>
        saveEnvironment(
          nextProviderEnvironmentWithFieldSecret(instance.environment, changed, secret),
        )
      }
      onRemove={(changed) =>
        saveEnvironment(
          providerEnvironmentWithoutNames(instance.environment, new Set([changed.name])),
        )
      }
    />
  ));
}

function SignIn({ open }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { account, provider, environmentId, machineLabel, readOnly, save } = open;
  const { instance, instanceId, driver, enabled } = account;
  const target = { environmentId, instanceId, readOnly };
  const turnOn = () => void save({ ...instance, enabled: true });
  if (driver === "codex" && readCodexSetupMode(instance.config) === "managed") {
    return (
      <CodexSetupSection
        {...target}
        provider={provider}
        mode="managed"
        enabled={enabled}
        onModeChange={(setupMode) =>
          void save({
            ...instance,
            config: { ...accountConfig(instance), setupMode },
          })
        }
      />
    );
  }
  if (driver === "antigravity" || (provider?.setup?.canInstall && !readOnly)) {
    const { binaryPath } = accountConfig(instance);
    return (
      <ProviderSetupSection
        {...target}
        environmentLabel={machineLabel}
        provider={provider}
        enabled={enabled}
        onEnable={turnOn}
        displayName={providerClients.get(driver)?.label ?? accountName(account)}
        {...(driver === "antigravity"
          ? {
              managedRuntime: true,
              authMethod: readAntigravityAuthMethod(instance.config),
              binaryPath: typeof binaryPath === "string" ? binaryPath.trim() : "",
            }
          : {})}
      />
    );
  }
  if (
    provider &&
    (provider.setup?.canAuthenticate || (driver === "acpRegistry" && provider.installed))
  ) {
    return (
      <ProviderAuthenticationSection
        key={`${environmentId}:${instanceId}`}
        {...target}
        environmentLabel={machineLabel}
        provider={provider}
      />
    );
  }
  const { status, email } = provider?.auth ?? { status: "unknown", email: undefined };
  return (
    <Row
      name={gt`Sign-in`}
      help={
        driver === "muse"
          ? gt`Done in a terminal on that machine, with: muse login`
          : gt`Done with the agent's own command on that machine.`
      }
      control={
        <ValueText>
          {status === "authenticated" ? (
            email ? (
              <ProviderAuthEmail email={email} />
            ) : (
              gt`Signed in`
            )
          ) : status === "unauthenticated" ? (
            gt`Signed out`
          ) : (
            gt`Not checked`
          )}
        </ValueText>
      }
    />
  );
}
