import { environmentMcpUrl, localEnvironmentMcpUrl } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";

import { useCloudLinkState } from "~/cloud/cloudLinkState";
import { t3ConnectMcpUrl } from "~/cloud/t3ConnectState";
import type { EnvironmentPresentation } from "~/state/environments";
import { usePreparedConnection } from "~/state/session";

/** Where an outside agent reaches a machine: through T3 Connect when it is on. */
export function useMcpUrl(
  { entry, environmentId }: EnvironmentPresentation,
  isHere: boolean,
): string | null {
  const cloudLink = useCloudLinkState(environmentId);
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  return (
    t3ConnectMcpUrl({
      thisMachine: true,
      tunnelHostname: cloudLink.data?.tunnelHostname,
      relayEndpoint: undefined,
    }) ??
    (isHere
      ? localEnvironmentMcpUrl({ entry })
      : environmentMcpUrl({ entry, connectedTarget: connection?.target }))
  );
}
