import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { isTailscaleHttpsEndpoint } from "~/components/settings/ConnectionsSettings.logic";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "~/state/desktopNetworkAccess";
import { useEnvironmentQuery } from "~/state/query";

const DEFAULT_TAILSCALE_SERVE_PORT = 443;

/** How others reach this computer, and changing it. Each change restarts its server, so it asks. */
export function useDesktopNetwork() {
  const gt = useGT();
  const m = useMessages();
  const bridge = window.desktopBridge;
  const query = useEnvironmentQuery(bridge ? desktopNetworkAccessStateAtom : null, m);
  const [busy, setBusy] = useState(false);
  const state = query.data?.serverExposureState ?? null;
  const tailscale = query.data?.advertisedEndpoints.find(isTailscaleHttpsEndpoint) ?? null;
  const change = async (question: string, title: string, run: () => Promise<unknown>) => {
    if ((await requestConfirmDialog(question)) !== true) return;
    setBusy(true);
    const failure = await run().then(
      () => null,
      (cause: unknown) => ({ cause }),
    );
    setBusy(false);
    refreshDesktopNetworkAccessState();
    if (failure === null) return;
    const { cause } = failure;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          cause instanceof Error
            ? (thrownErrorMessage(cause, m) ?? cause.message)
            : gt`Something went wrong.`,
      }),
    );
  };
  return {
    state,
    error: query.error,
    busy,
    tailscale,
    setNetwork: (on: boolean) =>
      change(
        on
          ? gt`Let other devices nearby connect?
T3 Code restarts its server here. Sessions that are working are interrupted.`
          : gt`Stop other devices nearby from connecting?
T3 Code restarts its server here. Sessions that are working are interrupted.`,
        gt`Could not change network access`,
        async () => bridge?.setServerExposureMode(on ? "network-accessible" : "local-only"),
      ),
    setTailscale: (on: boolean) =>
      change(
        on
          ? gt`Turn on the Tailscale address?
T3 Code restarts its server here. Sessions that are working are interrupted.`
          : gt`Turn off the Tailscale address?
T3 Code restarts its server here. Sessions that are working are interrupted, and machines that use this address lose it.`,
        gt`Could not change Tailscale`,
        async () =>
          bridge?.setTailscaleServeEnabled({
            enabled: on,
            port: state?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
          }),
      ),
  };
}
