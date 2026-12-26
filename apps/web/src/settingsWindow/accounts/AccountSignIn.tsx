import {
  canManageProviderAccount,
  readCodexSetupMode,
  signInKeyText,
  withProviderEnvironment,
} from "@t3tools/client-runtime/provider-instance-settings";
import {
  nextProviderEnvironmentWithFieldSecret,
  nextProviderEnvironmentWithFieldValue,
  providerEnvironmentWithoutNames,
} from "@t3tools/client-runtime/provider-environment-variables";
import { getProviderStatusKey, getProviderSummary } from "@t3tools/client-runtime/provider-status";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { CodexSetupSection } from "~/components/settings/CodexSetupSection";
import {
  AccountEmail,
  ProviderAuthenticationSection,
} from "~/components/settings/ProviderAuthenticationSection";
import {
  ProviderSignInKeyRow,
  readProviderEnvironmentVariable,
} from "~/components/settings/ProviderEnvironmentSection";
import { ProviderSetupSection } from "~/components/settings/ProviderSetupSection";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { useSecretSources } from "~/components/settings/SecretSourceInput";

import { ButtonControl, SelectControl, ValueText } from "../ui/controls";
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

/** The key an agent takes in place of a sign-in. A saved one is never shown again. */
function useSignInKey({ account, environmentId, readOnly, locks, save }: OpenAccount) {
  const m = useMessages();
  const secretSources = useSecretSources(environmentId);
  const [entering, setEntering] = useState(false);
  const { instance, driver } = account;
  const own = providerClients.get(driver)?.signInKey;
  if (own === undefined) return { signInKey: undefined, keyRow: undefined };
  const key = signInKeyText(own, m);
  const variable = readProviderEnvironmentVariable(instance.environment, key.name);
  const saveEnvironment = (environment: ReturnType<typeof providerEnvironmentWithoutNames>) =>
    save(withProviderEnvironment(instance, environment));
  return {
    signInKey: { ...key, onUse: () => setEntering(true) },
    keyRow:
      entering || variable ? (
        <ProviderSignInKeyRow
          signInKey={key}
          variable={variable}
          managedReason={
            locks?.wholeEnvironment || locks?.environmentNames.has(key.name)
              ? locks.reason
              : undefined
          }
          readOnly={readOnly}
          secretSources={secretSources}
          environmentId={environmentId}
          onChange={(value) =>
            saveEnvironment(nextProviderEnvironmentWithFieldValue(instance.environment, key, value))
          }
          onSecretChange={(secret) =>
            saveEnvironment(
              nextProviderEnvironmentWithFieldSecret(instance.environment, key, secret),
            )
          }
          onClose={() => {
            setEntering(false);
            if (variable === undefined) return;
            return saveEnvironment(
              providerEnvironmentWithoutNames(instance.environment, new Set([key.name])),
            );
          }}
        />
      ) : undefined,
  };
}

function SignIn({ open }: { readonly open: OpenAccount }) {
  const gt = useGT();
  const { account, provider, environmentId, machineLabel, readOnly, save } = open;
  const { instance, instanceId, driver, enabled } = account;
  const target = { environmentId, instanceId, readOnly };
  const { signInKey, keyRow } = useSignInKey(open);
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
        displayName={providerClients.get(driver)?.label ?? accountName(account)}
        {...(driver === "antigravity"
          ? {
              managedRuntime: true,
              binaryPath: typeof binaryPath === "string" ? binaryPath.trim() : "",
            }
          : { signInKey, keyRow })}
      />
    );
  }
  if (keyRow) return keyRow;
  if (provider && canManageProviderAccount(provider)) {
    return (
      <ProviderAuthenticationSection
        key={`${environmentId}:${instanceId}`}
        {...target}
        environmentLabel={machineLabel}
        provider={provider}
        signInKey={signInKey}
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
          : (signInKey?.choice ?? gt`Done with the agent's own command on that machine.`)
      }
      control={
        <>
          <ValueText>
            {status === "authenticated" ? (
              email ? (
                <AccountEmail email={email} />
              ) : (
                gt`Signed in`
              )
            ) : status === "unauthenticated" ? (
              gt`Signed out`
            ) : (
              gt`Not checked`
            )}
          </ValueText>
          {signInKey ? (
            <ButtonControl disabled={readOnly} onClick={signInKey.onUse}>
              {signInKey.action}
            </ButtonControl>
          ) : null}
        </>
      }
    />
  );
}
