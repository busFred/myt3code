import { type LinkExpiryOutcome, renewPeerLink } from "@t3tools/client-runtime/link-expiry";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AuthSessionLifetime } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as Result from "effect/Result";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { authEnvironment } from "./auth";
import { peerLinkEnvironment } from "./peerLinks";

// The failure cause can hold the request, and with it a pairing code; keep it out of the console.
const run = async <W, A, E>(
  command: Parameters<typeof runAtomCommand<W, A, E>>[1],
  input: W,
): Promise<Result.Result<A, unknown>> => {
  const result = await runAtomCommand(appAtomRegistry, command, input, {
    reportFailure: false,
    reportDefect: false,
  });
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
};

/** A 404 means the machine runs a T3 Code that predates the call. */
function isMissingEndpointFailure(failure: unknown, depth = 0): boolean {
  if (typeof failure !== "object" || failure === null || depth > 4) return false;
  if ("status" in failure && failure.status === 404) return true;
  if (
    "response" in failure &&
    typeof failure.response === "object" &&
    failure.response !== null &&
    "status" in failure.response &&
    failure.response.status === 404
  ) {
    return true;
  }
  return "cause" in failure && isMissingEndpointFailure(failure.cause, depth + 1);
}

/** Gives `link`, held by `sourceId`, a new lifetime on the machine it reaches. */
export async function setPeerLinkExpiry(
  sourceId: EnvironmentId,
  link: Pick<PeerLinkSummary, "environmentId" | "peerSessionId">,
  lifetime: AuthSessionLifetime,
): Promise<LinkExpiryOutcome> {
  const outcome = await renewPeerLink({
    link,
    lifetime,
    ops: {
      renew: (environmentId, input) => run(authEnvironment.renewClient, { environmentId, input }),
      isUnsupported: isMissingEndpointFailure,
      refreshSource: () =>
        run(authEnvironment.refreshPeerLinkExpiry, {
          environmentId: sourceId,
          input: { environmentId: link.environmentId },
        }),
      sleep: (millis) => new Promise<void>((resolve) => setTimeout(resolve, millis)),
      onSourceRefreshed: () =>
        appAtomRegistry.refresh(peerLinkEnvironment.list({ environmentId: sourceId, input: {} })),
    },
  });
  if (outcome.kind === "done") {
    appAtomRegistry.refresh(peerLinkEnvironment.list({ environmentId: sourceId, input: {} }));
  }
  return outcome;
}
