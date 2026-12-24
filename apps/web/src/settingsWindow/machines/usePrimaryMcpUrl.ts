import {
  type ConnectionCatalogEntry,
  localEnvironmentMcpUrl,
} from "@t3tools/client-runtime/connection";

import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";
import { t3ConnectMcpUrl } from "~/cloud/t3ConnectState";

/** Where an outside agent reaches this machine: through T3 Connect when it is on. */
export function usePrimaryMcpUrl(entry: ConnectionCatalogEntry): string | null {
  const cloudLink = usePrimaryCloudLinkState();
  return (
    t3ConnectMcpUrl({
      thisMachine: true,
      tunnelHostname: cloudLink.data?.tunnelHostname,
      relayEndpoint: undefined,
    }) ?? localEnvironmentMcpUrl({ entry })
  );
}
