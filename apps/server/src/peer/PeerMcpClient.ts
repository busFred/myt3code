import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PeerLinkError } from "@t3tools/contracts/peerLink";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "./PeerLinks.ts";

/** The only MCP protocol version a T3 Code `/mcp` registers. */
const PROTOCOL_VERSION = "2025-06-18";

/** A title can be any length; the header carrying it stays well under HTTP header limits. */
const SENDER_TITLE_MAX_LENGTH = 200;

const TOOL_LIST_TIMEOUT = "15 seconds";

/** The limits a call carries to the peer: the calling agent's modes here. */
export interface PeerCallLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * Calls a linked environment's T3 MCP tools as this environment's outside
 * agent. Each call carries the calling agent's limits in `T3-Mode-Limit`, so
 * the peer enforces the narrower of those and the link's own access.
 */
export class PeerMcpClient extends Context.Service<
  PeerMcpClient,
  {
    /** Calls `tool` on the peer and decodes its structured result with `success`. */
    readonly call: <S extends Schema.Decoder<unknown>>(input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly limits: PeerCallLimits;
      readonly questionCursor?: string | undefined;
      /** The thread here the call is made for, sent as `T3-Sender-Thread`. */
      readonly sender?: OrchestrationV2LinkedSender;
      readonly success: S;
    }) => Effect.Effect<S["Type"], OrchestratorMcpFailure>;
    /** The arguments `tool` takes there; none when it has no such tool. Runs nothing. */
    readonly toolArguments: (input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly limits: PeerCallLimits;
    }) => Effect.Effect<ReadonlySet<string>, OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerMcpClient") {}

const ToolCallResponse = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
      ),
      structuredContent: Schema.optional(Schema.Unknown),
      isError: Schema.optional(Schema.Boolean),
    }),
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeToolCallResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(ToolCallResponse));
const ToolListResponse = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        inputSchema: Schema.Struct({
          properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
        }),
      }),
    ),
  }),
});
const decodeToolListResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(ToolListResponse));
const unexpectedShape = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The linked environment answered in an unexpected shape.",
  });
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: OrchestratorMcpFailure.fields.code, message: Schema.String }),
  ),
);

const NOTHING_SENT =
  "The call did not run there. Retry once in a moment; if it fails again, tell the user instead of retrying.";
const OUTCOME_UNKNOWN =
  "The call may still have run there. Retry a read once. Do not repeat a send or launch unless reading there shows it did not arrive; if you cannot tell, tell the user the outcome is unknown.";

/**
 * A lost transport, as the agent that asked hears it: what kind of failure it
 * was, whether the call can have run there, and whether to retry. All stay
 * `orchestration_error`, which `RemoteDelegation` already follows again.
 */
export const transportFailure = {
  /** No address answered as this peer, so the token never left. */
  unreachable: (didNotAnswer: string) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `${didNotAnswer} It may be offline or asleep, or its address may have changed, and the call did not run there. Retrying right away rarely helps: go on with other work and try again later, or tell the user it is unreachable.`,
    }),
  /** The peer answered the reachability check, then no session started. */
  sessionNotStarted: new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `The linked environment answered a reachability check, then did not start a session. It may be waking up or restarting. ${NOTHING_SENT}`,
  }),
  /** The tool request left and no reply came back. */
  replyLost: new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `The connection to the linked environment dropped before its reply arrived. ${OUTCOME_UNKNOWN}`,
  }),
  /** A 5xx is mostly a tunnel or proxy speaking for a peer behind it, such as Cloudflare's 524. */
  gateway: (status: number, toolRequestSent: boolean) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `The linked environment's address answered HTTP ${status} instead of T3 Code. That is usually a tunnel or proxy in front of it reporting that T3 Code there is down, restarting, or took too long. ${toolRequestSent ? OUTCOME_UNKNOWN : NOTHING_SENT}`,
    }),
};

/** The handshake's own transport failure, kept apart from one after the tool request left. */
class PeerSessionNotStarted extends Schema.TaggedError<PeerSessionNotStarted>()(
  "PeerSessionNotStarted",
  { cause: Schema.Defect() },
) {}

/** A 5xx from the peer's address, which says nothing lasting about the link. */
class PeerGatewayError extends Schema.TaggedError<PeerGatewayError>()("PeerGatewayError", {
  status: Schema.Number,
  toolRequestSent: Schema.Boolean,
}) {}

/** A peer link problem, as the agent that asked hears it. */
const fromLinkError = (error: PeerLinkError) =>
  error.reason === "unreachable"
    ? transportFailure.unreachable(error.message)
    : new OrchestratorMcpFailure({
        code:
          error.reason === "unknown_link"
            ? "invalid_request"
            : error.reason === "expired" || error.reason === "incompatible"
              ? "capability_denied"
              : "orchestration_error",
        message: error.message,
      });

/** A peer whose links are off, by its user, policy or an older one's Labs beta. Not final: a task there resumes once they are on. */
const linkedEnvironmentsOffThere = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message:
    "The linked environment does not let agents on other machines work there now: its user switched that off, or its organization's policy does.",
});

/** A peer that refuses the link: revoked there, or, once the expiry it last named passed, ended. */
const refusedLink = (link: PeerLinks.ResolvedPeerLink["link"]) =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: DateTime.isLessThanOrEqualTo(link.expiresAt, now)
            ? `The link to ${link.label} expired. Link it again with a new pairing code from ${link.label}.`
            : "The linked environment no longer accepts this link. It may have been revoked there; link it again.",
        }),
      ),
    ),
  );

/** The body of an MCP response: JSON, or a single server-sent event carrying JSON. */
const responseJson = (contentType: string | undefined, text: string) =>
  contentType?.includes("text/event-stream") === true
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("")
    : text;

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  // One MCP session per peer and address, reused across calls. The peer keeps
  // sessions in memory, so a restart there answers 404 and we start a new one.
  const sessions = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const post = (url: string, token: string, body: unknown, headers: Record<string, string>) =>
    httpClient.execute(
      HttpClientRequest.post(`${url}/mcp`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        }),
        HttpClientRequest.setBody(HttpBody.text(JSON.stringify(body), "application/json")),
      ),
    );

  // A peer that renews a used link says when it now ends; one that does not sends nothing.
  const recordLinkExpiry = (
    { link, secretName }: Pick<PeerLinks.ResolvedPeerLink, "link" | "secretName">,
    headers: Readonly<Record<string, string>>,
  ) =>
    Option.match(
      Option.filter(
        Option.flatMap(
          Option.fromNullishOr(headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
          DateTime.make,
        ),
        (expiresAt) => DateTime.isGreaterThan(expiresAt, link.expiresAt),
      ),
      {
        onNone: () => Effect.void,
        onSome: (expiresAt) =>
          links.recordExpiry({ environmentId: link.environmentId, secretName, expiresAt }),
      },
    );

  const openSession = Effect.fn("PeerMcpClient.openSession")(
    function* (resolved: PeerLinks.ResolvedPeerLink, limitHeader: Record<string, string>) {
      const { link, url, token } = resolved;
      const initialized = yield* post(
        url,
        token,
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "t3code-peer", version: "1" },
          },
        },
        limitHeader,
      );
      const sessionId = initialized.headers["mcp-session-id"];
      if (initialized.status === 403) return yield* linkedEnvironmentsOffThere;
      if (initialized.status === 401) return yield* refusedLink(link);
      if (initialized.status >= 500) {
        return yield* new PeerGatewayError({ status: initialized.status, toolRequestSent: false });
      }
      if (initialized.status !== 200 || sessionId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `The linked environment refused to start an MCP session (HTTP ${initialized.status}).`,
        });
      }
      yield* recordLinkExpiry(resolved, initialized.headers);
      const notified = yield* post(
        url,
        token,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { ...limitHeader, "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL_VERSION },
      );
      if (notified.status >= 500) {
        return yield* new PeerGatewayError({ status: notified.status, toolRequestSent: false });
      }
      return sessionId;
    },
    // Only the handshake is bounded: a forwarded tool call may wait for minutes.
    (effect, { url }) =>
      effect.pipe(
        Effect.timeout(PeerLinks.probeTimeout(url)),
        Effect.catchTags({
          HttpClientError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
          TimeoutError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
        }),
      ),
  );

  /** Sends one request in the peer's session and returns the body of its answer. */
  const request = Effect.fn("PeerMcpClient.request")(function* (
    input: {
      readonly environmentId: EnvironmentId;
      readonly limits: PeerCallLimits;
      readonly questionCursor?: string | undefined;
      readonly sender?: OrchestrationV2LinkedSender;
    },
    method: "tools/call" | "tools/list",
    params: Record<string, unknown>,
  ) {
    const resolved = yield* links.resolve(input.environmentId);
    const limitHeader = {
      [McpInvocationContext.MODE_LIMIT_HEADER]: `${input.limits.runtimeMode}/${input.limits.interactionMode}`,
    };
    const senderHeader =
      input.sender === undefined
        ? {}
        : {
            [McpInvocationContext.SENDER_THREAD_HEADER]: [
              input.sender.environmentId,
              input.sender.threadId,
              // Whole code points, so a cut never leaves half an emoji for encodeURIComponent.
              Array.from(input.sender.title).slice(0, SENDER_TITLE_MAX_LENGTH).join(""),
            ]
              // encodeURIComponent throws on an unpaired surrogate, which a title can hold.
              .map((part) => encodeURIComponent(part.toWellFormed()))
              .join("/"),
          };
    // The peer keeps the name this environment paired with; this one follows a rename.
    const labelHeader = {
      [McpInvocationContext.LINK_LABEL_HEADER]: encodeURIComponent(
        `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${(yield* environment.getDescriptor).label}`.toWellFormed(),
      ),
    };
    const sessionKey = `${input.environmentId} ${resolved.url}`;
    const callOnce = (sessionId: string) =>
      post(
        resolved.url,
        resolved.token,
        {
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        },
        {
          ...limitHeader,
          ...senderHeader,
          ...(input.questionCursor === undefined
            ? {}
            : { [McpInvocationContext.QUESTION_CURSOR_HEADER]: input.questionCursor }),
          ...labelHeader,
          "mcp-session-id": sessionId,
          "mcp-protocol-version": PROTOCOL_VERSION,
        },
      );
    const existing = (yield* Ref.get(sessions)).get(sessionKey);
    const sessionId = existing ?? (yield* openSession(resolved, limitHeader));
    // The initialized session outlives a tool request, including a long wait or cancellation.
    if (existing === undefined) {
      yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, sessionId));
    }
    let response = yield* callOnce(sessionId);
    if (response.status === 404) {
      const renewed = yield* openSession(resolved, limitHeader);
      yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, renewed));
      response = yield* callOnce(renewed);
    }
    if (response.status === 401) return yield* refusedLink(resolved.link);
    if (response.status === 403) return yield* linkedEnvironmentsOffThere;
    if (response.status >= 500) {
      return yield* new PeerGatewayError({
        status: response.status,
        toolRequestSent: method === "tools/call",
      });
    }
    if (response.status !== 200) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `The linked environment answered HTTP ${response.status}.`,
      });
    }
    yield* recordLinkExpiry(resolved, response.headers);
    return responseJson(response.headers["content-type"], yield* response.text);
  });

  type RequestError = Effect.Error<ReturnType<typeof request>>;
  /** Records what the answer says about the link, and words a failure for the agent that asked. */
  const recorded = <A, R>(
    environmentId: EnvironmentId,
    effect: Effect.Effect<A, RequestError, R>,
  ): Effect.Effect<A, OrchestratorMcpFailure, R> =>
    effect.pipe(
      Effect.tapError((error) =>
        // Listing checks again whether the peer answers, so a stored
        // "did not answer" would only outlast the peer waking up.
        error._tag === "HttpClientError" ||
        error._tag === "PeerSessionNotStarted" ||
        error._tag === "PeerGatewayError" ||
        (error._tag === "PeerLinkError" && error.reason === "unreachable")
          ? Effect.void
          : links.recordOutcome(environmentId, { error: error.message }),
      ),
      // A refusal is still an answer: the link works, so only this call fails.
      Effect.tap(() => links.recordOutcome(environmentId, { error: null })),
      Effect.catchTags({
        PeerLinkError: (error) => Effect.fail(fromLinkError(error)),
        PeerSessionNotStarted: () => Effect.fail(transportFailure.sessionNotStarted),
        PeerGatewayError: (error) =>
          Effect.fail(transportFailure.gateway(error.status, error.toolRequestSent)),
        // Past the handshake, so the tool request left before the transport dropped.
        HttpClientError: () => Effect.fail(transportFailure.replyLost),
      }),
    );

  const toolArguments: PeerMcpClient["Service"]["toolArguments"] = Effect.fn(
    "PeerMcpClient.toolArguments",
  )(function* (input) {
    const list = request(input, "tools/list", {}).pipe(
      Effect.timeout(TOOL_LIST_TIMEOUT),
      // Only a list was asked for, so a lost or late reply ran nothing there.
      Effect.catchTags({
        HttpClientError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
        TimeoutError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
      }),
      Effect.flatMap((body) => decodeToolListResponse(body).pipe(Effect.mapError(unexpectedShape))),
    );
    const { result } = yield* recorded(input.environmentId, list);
    const tool = result.tools.find(({ name }) => name === input.tool);
    return new Set(Object.keys(tool?.inputSchema.properties ?? {}));
  });

  const call: PeerMcpClient["Service"]["call"] = Effect.fn("PeerMcpClient.call")(
    function* (input) {
      const body = yield* request(input, "tools/call", {
        name: input.tool,
        arguments: input.arguments,
      }).pipe(
        Effect.flatMap((text) =>
          decodeToolCallResponse(text).pipe(Effect.mapError(unexpectedShape)),
        ),
      );
      if (body.error !== undefined) {
        return Result.fail(
          new OrchestratorMcpFailure({ code: "invalid_request", message: body.error.message }),
        );
      }
      if (body.result === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The linked environment returned no result.",
        });
      }
      const text = body.result.content.map((part) => part.text ?? "").join("");
      if (body.result.isError === true) {
        // A refusal keeps the peer's own code, so the agent sees why it was refused.
        const refused = decodeFailure(text);
        return Result.fail(
          refused._tag === "Some"
            ? new OrchestratorMcpFailure({
                code: refused.value.code,
                message: refused.value.message,
              })
            : new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: text || "The linked environment refused the call.",
              }),
        );
      }
      const success = Schema.fromJsonString(input.success);
      return yield* Schema.decodeEffect(success)(text).pipe(
        Effect.map(Result.succeed),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the peer's malformed answer is not relayed to the agent
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message:
                "The linked environment's answer did not match this version. Update both environments.",
            }),
        ),
      );
    },
    (effect, input) =>
      recorded(input.environmentId, effect).pipe(Effect.flatMap(Effect.fromResult)),
  );

  return PeerMcpClient.of({ call, toolArguments });
});

export const layer = Layer.effect(PeerMcpClient, make);
