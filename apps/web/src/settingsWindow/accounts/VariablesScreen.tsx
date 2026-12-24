import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import {
  ProviderEnvironmentSection,
  providerEnvironmentWithoutNames,
} from "~/components/settings/ProviderInstanceCard";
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
  // Keys with a row of their own on the account's screen stay there.
  const placed = new Set(
    (providerClients.get(account?.driver)?.environmentFields ?? []).map((field) => field.name),
  );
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
                void save(environment.length > 0 ? { ...rest, environment } : rest);
              }}
            />
          </ReusedRows>
        </div>
      ) : null}
    </SubScreen>
  );
}
