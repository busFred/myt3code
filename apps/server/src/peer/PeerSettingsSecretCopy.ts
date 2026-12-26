import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import {
  type PeerLinkSettingsSecretRequest,
  type PeerLinkSettingsSecretResponse,
  SETTINGS_SECRET_COPY_SCOPES,
  type SettingsSecretCopyInput,
  type SettingsSecretCopyRefusal,
  type SettingsSecretCopyResult,
} from "@t3tools/contracts/settingsSecretCopy";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type * as Headers from "effect/http/Headers";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";

const SettingsSecretApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/**
 * The linked side: saves one secret the environment linking here sends over a full-access link.
 * Write-only: nothing here ever answers with a stored value.
 */
export class PeerSettingsSecretReceiver extends Context.Service<
  PeerSettingsSecretReceiver,
  {
    readonly receive: (
      caller: EnvironmentAuth.McpClientSession,
      request: PeerLinkSettingsSecretRequest,
      headers: Headers.Headers,
    ) => Effect.Effect<
      PeerLinkSettingsSecretResponse,
      ServerSettingsError | CloudLink.CloudLinkInternalError
    >;
  }
>()("t3/peer/PeerSettingsSecretCopy/PeerSettingsSecretReceiver") {}

/**
 * The linking side: copies one of this environment's saved secrets to an environment it links to
 * at full access, over a direct address. The value goes only after the linked environment said it
 * would take it there.
 */
export class PeerSettingsSecretCopy extends Context.Service<
  PeerSettingsSecretCopy,
  {
    readonly copyToLinked: (
      input: SettingsSecretCopyInput,
      client: { readonly scopes: ReadonlyArray<AuthEnvironmentScope> },
    ) => Effect.Effect<SettingsSecretCopyResult>;
  }
>()("t3/peer/PeerSettingsSecretCopy") {}

const hostnameOf = (host: string) => URL.parse(`http://${host}`)?.hostname.toLowerCase();

const makeReceiver = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const cloudLink = yield* CloudLink.CloudLink;
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const disabled =
    managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments") !== undefined;

  /**
   * Whether the request crossed a Cloudflare edge, which ends TLS there and sees the body:
   * T3 Connect's tunnel does, and Cloudflare adds these headers to everything it forwards.
   */
  const relayed = (headers: Headers.Headers) =>
    headers["cf-ray"] !== undefined || headers["cf-connecting-ip"] !== undefined
      ? Effect.succeed(true)
      : cloudLink
          .linkState()
          .pipe(
            Effect.map(
              (state) =>
                state.tunnelHostname !== undefined &&
                headers.host !== undefined &&
                hostnameOf(headers.host) === state.tunnelHostname.toLowerCase(),
            ),
          );

  const receive: PeerSettingsSecretReceiver["Service"]["receive"] = Effect.fn(
    "PeerSettingsSecretReceiver.receive",
  )(function* (caller, request, headers) {
    const refused = (
      reason: NonNullable<PeerLinkSettingsSecretResponse["reason"]>,
    ): PeerLinkSettingsSecretResponse => ({ outcome: "refused", reason });
    if (disabled) return refused("disabled");
    // As for client pairing: a full-access link's agents already run as this machine's user and
    // could edit its settings, so this adds no power. Any lower link would gain some.
    if (
      !caller.peerLink ||
      caller.access !== "full-access" ||
      (maxRuntimeMode !== undefined && maxRuntimeMode !== "full-access")
    ) {
      return refused("not_a_full_access_link");
    }
    // Never more than the client that asked holds where it asked.
    if (!SETTINGS_SECRET_COPY_SCOPES.every((scope) => request.scopes.includes(scope))) {
      return refused("scopes");
    }
    if (yield* relayed(headers)) return refused("relay_address");
    const receipt = yield* serverSettings.receiveSecretSlot(request.slot, {
      destination: request.destination,
      replace: request.replace,
      value: request.value,
    });
    const response: PeerLinkSettingsSecretResponse =
      receipt === "ready" || receipt === "copied" || receipt === "exists"
        ? { outcome: receipt }
        : refused(receipt);
    if (request.value !== undefined) {
      yield* Effect.logInfo("A linked environment copied a saved secret here", {
        from: caller.label,
        slot: request.slot,
        outcome: response.outcome,
        reason: response.reason,
      });
    }
    return response;
  });

  return PeerSettingsSecretReceiver.of({ receive });
});

export const layerReceiver = Layer.effect(PeerSettingsSecretReceiver, makeReceiver);

type PeerAnswer =
  | { readonly _tag: "answered"; readonly response: PeerLinkSettingsSecretResponse }
  | { readonly _tag: "unreachable" | "unauthorized" | "failed" };

const fromPeer = (response: PeerLinkSettingsSecretResponse): SettingsSecretCopyResult => {
  if (response.outcome === "copied" || response.outcome === "exists") {
    return { outcome: response.outcome };
  }
  const reasons: Record<
    NonNullable<PeerLinkSettingsSecretResponse["reason"]>,
    SettingsSecretCopyRefusal
  > = {
    disabled: "linked_environments_off",
    not_a_full_access_link: "link_not_full_access",
    scopes: "failed",
    relay_address: "relay_address_refused",
    missing_slot: "target_missing_slot",
    destination_mismatch: "destination_mismatch",
    policy_locked: "policy_locked",
  };
  // `ready` answers only a check, never a write.
  return {
    outcome: "refused",
    reason: response.reason === undefined ? "failed" : reasons[response.reason],
  };
};

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;
  // Only the address that answered as the peer may receive the token and the value.
  const peerHttpClient = HttpClient.transform(httpClient, (response) =>
    Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );

  /**
   * One request over the link. No cause is logged or returned, and defects are caught too: a
   * failed request carries its body, which may hold the value.
   */
  const post = (
    peer: PeerLinks.ResolvedPeerLink,
    payload: PeerLinkSettingsSecretRequest,
  ): Effect.Effect<PeerAnswer> =>
    HttpApiClient.make(SettingsSecretApi, { baseUrl: peer.url }).pipe(
      Effect.provideService(HttpClient.HttpClient, peerHttpClient),
      Effect.flatMap((api) =>
        api.peerLink.settingsSecret({
          headers: { authorization: `Bearer ${peer.token}` },
          payload,
        }),
      ),
      Effect.timeout(PeerLinks.probeTimeout(peer.url)),
      Effect.map((response): PeerAnswer => ({ _tag: "answered", response })),
      Effect.catchTags({
        HttpClientError: (error) =>
          Effect.succeed<PeerAnswer>({
            _tag: error.reason._tag === "TransportError" ? "unreachable" : "failed",
          }),
        TimeoutError: () => Effect.succeed<PeerAnswer>({ _tag: "unreachable" }),
        EnvironmentHttpUnauthorizedError: () =>
          Effect.succeed<PeerAnswer>({ _tag: "unauthorized" }),
      }),
      Effect.orElseSucceed((): PeerAnswer => ({ _tag: "failed" })),
      Effect.catchDefect(() => Effect.succeed<PeerAnswer>({ _tag: "failed" })),
    );

  const answerOf = (
    answer: Exclude<PeerAnswer, { _tag: "answered" }>,
  ): SettingsSecretCopyResult => ({
    outcome: "refused",
    // The peer no longer takes the link's token: it was revoked or ended there.
    reason: answer._tag === "unauthorized" ? "no_link" : answer._tag,
  });

  const attempt = Effect.fnUntraced(function* (
    input: SettingsSecretCopyInput,
    scopes: ReadonlyArray<AuthEnvironmentScope>,
  ): Effect.fn.Return<SettingsSecretCopyResult> {
    const refused = (reason: SettingsSecretCopyRefusal): SettingsSecretCopyResult => ({
      outcome: "refused",
      reason,
    });
    if (links.disabled !== undefined) return refused("linked_environments_off");
    const stored = yield* links
      .get(input.targetEnvironmentId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(stored)) return refused("no_link");
    if (DateTime.isLessThanOrEqualTo(stored.value.expiresAt, yield* DateTime.now)) {
      return refused("no_link");
    }
    if (stored.value.access !== "full-access") return refused("link_not_full_access");
    const source = yield* serverSettings.readSecretSlot(input.slot).pipe(Effect.option);
    if (Option.isNone(source)) return refused("failed");
    if (source.value._tag === "Refused") return refused(source.value.reason);
    const request: PeerLinkSettingsSecretRequest = {
      slot: input.slot,
      destination: source.value.destination,
      replace: input.replace === true,
      // Only the scopes the receiver checks: an older receiver refuses a scope it does not know.
      scopes: SETTINGS_SECRET_COPY_SCOPES.filter((scope) => scopes.includes(scope)),
    };
    // Each address the peer says reaches it through a relay is skipped, so a direct one is used.
    const relayed: Array<string> = [];
    while (true) {
      const resolved = yield* links
        .resolve(input.targetEnvironmentId, { skip: relayed })
        .pipe(Effect.result);
      if (Result.isFailure(resolved)) {
        if (relayed.length > 0) return refused("relay_address_refused");
        const reason = resolved.failure.reason;
        return refused(
          reason === "expired" || reason === "unknown_link" ? "no_link" : "unreachable",
        );
      }
      const peer = resolved.success;
      if (peer.capabilities.peerSettingsSecretCopy !== true) return refused("unsupported");
      // First without the value: it leaves only for an address and slot that take it.
      const check = yield* post(peer, request);
      if (check._tag !== "answered") return answerOf(check);
      if (check.response.outcome === "refused" && check.response.reason === "relay_address") {
        relayed.push(peer.url);
        continue;
      }
      if (check.response.outcome !== "ready") return fromPeer(check.response);
      const sent = yield* post(peer, { ...request, value: source.value.value });
      return sent._tag === "answered" ? fromPeer(sent.response) : answerOf(sent);
    }
  });

  const copyToLinked: PeerSettingsSecretCopy["Service"]["copyToLinked"] = Effect.fn(
    "PeerSettingsSecretCopy.copyToLinked",
  )(function* (input, client) {
    const result = yield* attempt(input, client.scopes);
    yield* Effect.logInfo("Saved-secret copy to a linked environment finished", {
      to: input.targetEnvironmentId,
      slot: input.slot,
      outcome: result.outcome,
      reason: result.reason,
    });
    return result;
  });

  return PeerSettingsSecretCopy.of({ copyToLinked });
});

export const layer = Layer.effect(PeerSettingsSecretCopy, make);
