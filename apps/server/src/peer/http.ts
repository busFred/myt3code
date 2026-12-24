import {
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@t3tools/contracts/environmentConnectHttp";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EverywhereSync from "./EverywhereSync.ts";
import * as PeerClientPairing from "./PeerClientPairing.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerSettingsSecretCopy from "./PeerSettingsSecretCopy.ts";

// The response is a credential.
const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

/**
 * A link session is accepted on `/mcp` and here, nowhere else. These are routes and not MCP
 * tools so that no agent's tool list can hold them: thread credentials never authenticate here.
 */
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "peerLink",
  Effect.fnUntraced(function* (handlers) {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const issuer = yield* PeerClientPairing.PeerClientPairingIssuer;
    const secretReceiver = yield* PeerSettingsSecretCopy.PeerSettingsSecretReceiver;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const everywhereChanges = yield* EverywhereSync.EverywhereChanges;
    const peerLinks = yield* PeerLinks.PeerLinks;

    /** The link session making this request, and the request. */
    const linkCaller = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // A browser never holds a link's token; refuse one before reading credentials, as `/mcp` does.
      if (request.headers.origin !== undefined) {
        return yield* new EnvironmentHttpForbiddenError({
          message: "This route does not accept browser requests.",
        });
      }
      const caller = yield* auth.authenticateMcpClient(request).pipe(
        Effect.mapError((error) =>
          EnvironmentAuth.isServerAuthCredentialError(error)
            ? new EnvironmentHttpUnauthorizedError({
                message: "Only a linked environment's session is accepted here.",
              })
            : new EnvironmentHttpInternalServerError({
                message: "The session could not be checked.",
              }),
        ),
      );
      return { caller, request };
    });

    const notShared = new EnvironmentHttpForbiddenError({
      message: "Only a full-access link of this environment's own machines shares settings.",
    });
    const everywhereFailed = (error: ServerSettingsError) =>
      Effect.logError("Could not read the settings a linked environment asked for.", {
        operation: error.operation,
      }).pipe(
        Effect.andThen(
          Effect.fail(
            new EnvironmentHttpInternalServerError({ message: "The settings could not be read." }),
          ),
        ),
      );
    const everywhereContext = yield* Effect.context<
      EverywhereSync.EverywhereChanges | PeerLinks.PeerLinks | ServerSettings.ServerSettingsService
    >();

    return handlers
      .handle(
        "clientPairing",
        Effect.fn("environment.peerLink.clientPairing")(function* (args) {
          yield* noStore;
          const { caller } = yield* linkCaller;
          return yield* issuer.issue(caller, args.payload).pipe(
            Effect.catchTags({
              PeerClientPairingRefused: (error) =>
                Effect.fail(new EnvironmentHttpForbiddenError({ message: error.message })),
            }),
            Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, () =>
              Effect.fail(
                new EnvironmentHttpUnauthorizedError({
                  message: "Only a linked environment's session is accepted here.",
                }),
              ),
            ),
            Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (cause) =>
              Effect.logError("Could not mint a client pairing for a linked environment.", {
                cause,
              }).pipe(
                Effect.andThen(
                  Effect.fail(
                    new EnvironmentHttpInternalServerError({
                      message: "The pairing could not be created.",
                    }),
                  ),
                ),
              ),
            ),
          );
        }),
      )
      .handle(
        "settingsSecret",
        // Write-only: the response is an outcome, never a stored value.
        Effect.fn("environment.peerLink.settingsSecret")(function* (args) {
          yield* noStore;
          const { caller, request } = yield* linkCaller;
          return yield* secretReceiver.receive(caller, args.payload, request.headers).pipe(
            // Only the failing step is logged: a settings error's cause can echo what was saved.
            Effect.catchTags({
              ServerSettingsError: (error) =>
                Effect.logError("Could not save a secret a linked environment sent.", {
                  operation: error.operation,
                }),
              CloudLinkInternalError: (error) =>
                Effect.logError("Could not tell how a linked environment's request arrived.", {
                  operation: error.operation,
                }),
            }),
            Effect.filterOrFail(
              (response) => response !== undefined,
              () =>
                new EnvironmentHttpInternalServerError({
                  message: "The secret could not be saved.",
                }),
            ),
          );
        }),
      )
      .handle(
        "everywhere",
        Effect.fn("environment.peerLink.everywhere")(function* (args) {
          yield* noStore;
          yield* everywhereCaller;
          const { everywhere } = yield* serverSettings.getSettings.pipe(
            Effect.tapError((error) =>
              Effect.logError("Could not read the settings a linked environment asked for.", {
                operation: error.operation,
              }),
            ),
            Effect.mapError(
              () =>
                new EnvironmentHttpInternalServerError({
                  message: "The settings could not be read.",
                }),
            ),
          );
          const { environmentId } = args.payload;
          const link =
            environmentId === undefined
              ? Option.none()
              : yield* peerLinks.get(environmentId).pipe(Effect.orElseSucceed(() => Option.none()));
          const linkSessionId = Option.getOrUndefined(link)?.peerSessionId;
          return { entries: everywhere, ...(linkSessionId === undefined ? {} : { linkSessionId }) };
        }),
      )
      .handle(
        "everywhereChanged",
        Effect.fn("environment.peerLink.everywhereChanged")(function* () {
          yield* noStore;
          yield* everywhereCaller;
          yield* everywhereChanges.told;
          return {};
        }),
      );
  }),
);
