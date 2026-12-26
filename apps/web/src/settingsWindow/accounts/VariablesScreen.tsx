import { providerEnvironmentWithoutNames } from "@t3tools/client-runtime/provider-environment-variables";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";

import { ProviderEnvironmentSection } from "~/components/settings/ProviderEnvironmentSection";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { useSecretSources } from "~/components/settings/SecretSourceInput";

import { SubScreen } from "../ui/SubScreen";
import { accountName } from "./AccountIcon";
import { ReusedRows } from "./ReusedRows";
import { useAccount } from "./useAccount";

/** Each value is saved as soon as it is entered. */
export function VariablesScreen({
  environmentId,
  parts: [id = ""],
}: {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const { account, readOnly, locks, save } = useAccount(environmentId, id as ProviderInstanceId);
  const secretSources = useSecretSources(environmentId);
  const instance = account?.instance;
  // The key an agent signs in with has a row of its own on the account's screen.
  const signInKey = providerClients.get(account?.driver)?.signInKey;
  const placed = new Set(signInKey ? [signInKey.name] : []);
  return (
    <SubScreen
      title={gt`Variables`}
      parentTitle={account ? accountName(account) : id}
      help={gt`Only this agent gets them. Secret values are stored apart and never shown again.`}
    >
      {instance ? (
        <div
          inert={readOnly || locks?.wholeEnvironment === true}
          className={readOnly || locks?.wholeEnvironment ? "opacity-60" : undefined}
        >
          {locks?.wholeEnvironment ? (
            <p className="mt-2 text-sm text-muted-foreground">{locks.reason}</p>
          ) : null}
          <ReusedRows>
            <ProviderEnvironmentSection
              environment={providerEnvironmentWithoutNames(instance.environment, placed)}
              environmentId={environmentId}
              secretSources={secretSources}
              managed={locks && { names: locks.environmentNames, reason: locks.reason }}
              onChange={(variables) => {
                const { environment: current = [], ...rest } = instance;
                const environment = [
                  ...current.filter((variable) => placed.has(variable.name)),
                  ...variables.filter((variable) => variable.name.trim() !== ""),
                ];
                return save(environment.length > 0 ? { ...rest, environment } : rest);
              }}
            />
          </ReusedRows>
        </div>
      ) : null}
    </SubScreen>
  );
}
