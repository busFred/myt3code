import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import {
  ConnectionDiagnosisPanel,
  useConnectionDiagnosis,
} from "~/components/settings/ConnectionDiagnosisDetails";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { type EnvironmentPresentation, useEnvironment } from "~/state/environments";

import { useSettingsWindowLocation } from "../location";
import { SubScreen } from "../ui/SubScreen";

/** Where the way to a machine breaks, and what to try. */
export function WhyScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  return environment === null ? (
    <SubScreen
      title={gt`Why it can't be reached`}
      help={<T>This machine is no longer in the list.</T>}
    />
  ) : (
    <Why environment={environment} />
  );
}

function Why({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { diagnosis, relayOnly } = useConnectionDiagnosis(environment);
  return (
    <SubScreen
      title={gt`Why it can't be reached`}
      parentTitle={environment.label}
      help={
        diagnosis?.headline ??
        (environment.connection.phase === "connected" ? (
          <T>It is connected again.</T>
        ) : (
          <T>Nothing has failed yet.</T>
        ))
      }
    >
      {diagnosis === null ? null : (
        <div className="mt-3">
          <ConnectionDiagnosisPanel
            hostLabel={environment.label}
            diagnosis={diagnosis}
            reloadsToRetry={environment.connection.signInMissing === true}
            onRetry={() =>
              void runAtomCommand(
                appAtomRegistry,
                environmentCatalog.retryNow,
                environment.environmentId,
              )
            }
            onAddRoute={relayOnly ? () => openScreen("addresses", environment.environmentId) : null}
          />
        </div>
      )}
    </SubScreen>
  );
}
