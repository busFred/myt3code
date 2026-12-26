import type { AuthPairingCredentialResult } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";

const QUIET = { reportFailure: false, reportDefect: false } as const;

/**
 * One unused sign-in code on `environmentId`, made when the screen opens and cancelled when it
 * closes or moves on. `label` names the sign-in it makes; without one the device names itself.
 */
export function usePairingCode(environmentId: EnvironmentId | null, label?: string) {
  const [state, setState] = useState<
    | { readonly status: "loading" | "failed" }
    | {
        readonly status: "ready";
        readonly environmentId: EnvironmentId;
        readonly code: AuthPairingCredentialResult;
      }
  >({ status: "loading" });
  // A new object asks for a new code.
  const [request, setRequest] = useState({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a code lives on the server for as long as this screen shows it
  useEffect(() => {
    if (environmentId === null) return;
    let open = request !== null;
    let made: string | null = null;
    const cancel = (id: string) =>
      void runAtomCommand(
        appAtomRegistry,
        authEnvironment.revokePairingLink,
        { environmentId, input: { id } },
        QUIET,
      );
    void runAtomCommand(
      appAtomRegistry,
      authEnvironment.createPairingCredential,
      {
        environmentId,
        input: { ...(label === undefined ? {} : { label }), lifetime: { _tag: "never" } },
      },
      QUIET,
    ).then((result) => {
      if (result._tag !== "Success") {
        if (open) setState({ status: "failed" });
        return;
      }
      if (!open) return cancel(result.value.id);
      made = result.value.id;
      setState({ status: "ready", environmentId, code: result.value });
    });
    return () => {
      open = false;
      setState({ status: "loading" });
      // One that was used is gone there already, and cancelling it does nothing.
      if (made !== null) cancel(made);
    };
  }, [environmentId, label, request]);
  return {
    state:
      state.status === "ready" && state.environmentId !== environmentId
        ? ({ status: "loading" } as const)
        : state,
    renew: () => setRequest({}),
  };
}
