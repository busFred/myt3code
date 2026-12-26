import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AuthProvidersManageScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { McpServerName } from "@t3tools/contracts/agentTools";
import type {
  PeerLinkSettingsSecretRequest,
  SettingsSecretCopySlot,
} from "@t3tools/contracts/settingsSecretCopy";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type {
  ServerSettings as ServerSettingsValue,
  ServerSettingsError,
} from "@t3tools/contracts/settings";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Toolkit from "effect/ai/Toolkit";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerSettingsSecretCopy from "./PeerSettingsSecretCopy.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  type ServedPeer,
  servePeer,
} from "./PeerLinks.testkit.ts";

const SECRET = "sk-copy-7d1f0c94e2b8a6";
const OTHER = "sk-box-own-55a3e10f";

const laptop = descriptorOf("environment-laptop", "Laptop", { peerSettingsSecretCopy: true });
const box = descriptorOf("environment-box", "Box", { peerSettingsSecretCopy: true });
const NoTools = Toolkit.make();
const owner = { scopes: AuthStandardClientScopes };

const serveBox = (descriptor: ExecutionEnvironmentDescriptor = box) =>
  servePeer(
    descriptor,
    McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
  );

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

interface Sent {
  readonly url: string;
  readonly body: string;
}

/**
 * The laptop's HTTP client, recording every request it sends. With `fail`, a request carrying
 * the secret fails in a way that holds it: a server echoing the body, or a dropped connection.
 */
const layerRecordingClient = (sent: Array<Sent>, fail?: "echo" | "transport") =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return HttpClient.transform(client, (effect, request) => {
        const body = bodyOf(request);
        sent.push({ url: request.url, body });
        if (fail === undefined || !body.includes(SECRET)) return effect;
        return fail === "echo"
          ? Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({ _tag: "EnvironmentHttpInternalServerError", message: body }),
                  { status: 500, headers: { "content-type": "application/json" } },
                ),
              ),
            )
          : Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause: new Error(`connection reset while sending ${body}`),
                }),
              }),
            );
      });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));

const makeLaptop = (sent: Array<Sent> = [], fail?: "echo" | "transport") =>
  Effect.gen(function* () {
    const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
    const copy = yield* PeerSettingsSecretCopy.layer.pipe(
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(layerRecordingClient(sent, fail)),
      Layer.build,
    );
    return {
      links: Context.get(linking, PeerLinks.PeerLinks),
      settings: Context.get(linking, ServerSettings.ServerSettingsService),
      copy: Context.get(copy, PeerSettingsSecretCopy.PeerSettingsSecretCopy),
    };
  });

type Settings = ServerSettings.ServerSettingsService["Service"];

interface SlotCase {
  readonly name: string;
  readonly slot: SettingsSecretCopySlot;
  /** Saves `value` there, or only the slot's owner when `value` is undefined. */
  readonly seed: (
    settings: Settings,
    value: string | undefined,
  ) => Effect.Effect<unknown, ServerSettingsError>;
  readonly read: (settings: ServerSettingsValue) => unknown;
}

const claude = ProviderDriverKind.make("claudeAgent");
const claudeId = ProviderInstanceId.make("claudeAgent");
const antigravity = ProviderDriverKind.make("antigravity");
const antigravityId = ProviderInstanceId.make("antigravity");
const generatorId = ProviderInstanceId.make("openrouter");
const httpServer = McpServerName.make("github");
const stdioServer = McpServerName.make("search");

const providerSlot: SettingsSecretCopySlot = {
  kind: "providerEnvironment",
  providerInstanceId: claudeId,
  driver: claude,
  name: "ANTHROPIC_API_KEY",
};

const seedClaude = (settings: Settings, value: string | undefined) =>
  settings.updateProviderInstance({
    operation: "upsert",
    instanceId: claudeId,
    instance: {
      driver: claude,
      environment:
        value === undefined ? [] : [{ name: "ANTHROPIC_API_KEY", value, sensitive: true }],
    },
  });

const slotCases: ReadonlyArray<SlotCase> = [
  {
    name: "a provider's sensitive variable",
    slot: providerSlot,
    seed: seedClaude,
    read: (settings) =>
      settings.providerInstances[claudeId]?.environment?.find(
        (variable) => variable.name === "ANTHROPIC_API_KEY" && variable.sensitive,
      )?.value,
  },
  {
    name: "a provider's secret config field",
    slot: {
      kind: "providerConfig",
      providerInstanceId: antigravityId,
      driver: antigravity,
      field: "apiKey",
    },
    seed: (settings, value) =>
      settings.updateProviderInstance({
        operation: "upsert",
        instanceId: antigravityId,
        instance: { driver: antigravity, config: value === undefined ? {} : { apiKey: value } },
      }),
    read: (settings) =>
      (settings.providerInstances[antigravityId]?.config as { apiKey?: unknown } | undefined)
        ?.apiKey,
  },
  {
    name: "a text generator's key",
    slot: { kind: "textGenerator", textGeneratorId: generatorId, field: "apiKey" },
    seed: (settings, value) =>
      settings.updateSettings({
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            baseUrl: "https://openrouter.ai/api/v1",
            apiKey: value ?? "",
            enabled: true,
          },
        },
      }),
    read: (settings) => settings.textGenerators[generatorId]?.apiKey,
  },
  {
    name: "an MCP server's sensitive header",
    slot: { kind: "mcpServer", server: httpServer, variable: "header", name: "Authorization" },
    seed: (settings, value) =>
      settings.updateSettings({
        mcpServers: {
          [httpServer]: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://api.githubcopilot.com/mcp/",
              headers:
                value === undefined ? [] : [{ name: "Authorization", value, sensitive: true }],
            },
          },
        },
      }),
    read: (settings) => {
      const transport = settings.mcpServers[httpServer]?.transport;
      return transport?.type === "http"
        ? transport.headers.find((header) => header.name === "Authorization" && header.sensitive)
            ?.value
        : undefined;
    },
  },
  {
    name: "an MCP server's sensitive variable",
    slot: { kind: "mcpServer", server: stdioServer, variable: "env", name: "SEARCH_TOKEN" },
    seed: (settings, value) =>
      settings.updateSettings({
        mcpServers: {
          [stdioServer]: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "search-mcp",
              args: [],
              env: value === undefined ? [] : [{ name: "SEARCH_TOKEN", value, sensitive: true }],
            },
          },
        },
      }),
    read: (settings) => {
      const transport = settings.mcpServers[stdioServer]?.transport;
      return transport?.type === "stdio"
        ? transport.env.find((variable) => variable.name === "SEARCH_TOKEN" && variable.sensitive)
            ?.value
        : undefined;
    },
  },
];

const boxValue = (b: ServedPeer, read: SlotCase["read"]) =>
  b.settings.getSettings.pipe(Effect.map(read));

it.effect.each(slotCases)(
  "copies $name over a full-access link, and asks before replacing the box's own",
  ({ slot, seed, read }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox();
        const sent: Array<Sent> = [];
        const a = yield* makeLaptop(sent);
        yield* linkTo(a.links, b, "full-access");
        yield* seed(a.settings, SECRET);
        yield* seed(b.settings, undefined);

        const input = { targetEnvironmentId: box.environmentId, slot };
        expect(yield* a.copy.copyToLinked(input, owner)).toEqual({ outcome: "copied" });
        expect(yield* boxValue(b, read)).toBe(SECRET);

        // The box holds its own now: nothing is sent until the user says to replace it.
        yield* seed(b.settings, OTHER);
        sent.length = 0;
        expect(yield* a.copy.copyToLinked(input, owner)).toEqual({ outcome: "exists" });
        expect(yield* boxValue(b, read)).toBe(OTHER);
        expect(sent.some((request) => request.body.includes(SECRET))).toBe(false);

        expect(yield* a.copy.copyToLinked({ ...input, replace: true }, owner)).toEqual({
          outcome: "copied",
        });
        expect(yield* boxValue(b, read)).toBe(SECRET);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("never sends a key over an address that reaches the box through T3 Connect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const sent: Array<Sent> = [];
      const a = yield* makeLaptop(sent);
      yield* linkTo(a.links, b, "full-access");
      yield* seedClaude(a.settings, SECRET);
      yield* seedClaude(b.settings, undefined);
      yield* Ref.set(b.tunnelHostname, "127.0.0.1");

      const input = { targetEnvironmentId: box.environmentId, slot: providerSlot };
      expect(yield* a.copy.copyToLinked(input, owner)).toEqual({
        outcome: "refused",
        reason: "relay_address_refused",
      });
      expect(sent.some((request) => request.url.endsWith("/api/peer-link/settings-secret"))).toBe(
        true,
      );
      expect(sent.some((request) => request.body.includes(SECRET))).toBe(false);
      expect(yield* boxValue(b, slotCases[0]!.read)).toBeUndefined();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  { fail: "echo" as const, reason: "failed" },
  { fail: "transport" as const, reason: "unreachable" },
])(
  "a failed send holding the key ($fail) never reaches the result or the logs",
  ({ fail, reason }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox();
        const sent: Array<Sent> = [];
        const a = yield* makeLaptop(sent, fail);
        yield* linkTo(a.links, b, "full-access");
        yield* seedClaude(a.settings, SECRET);
        yield* seedClaude(b.settings, undefined);

        const logs: Array<string> = [];
        const result = yield* a.copy
          .copyToLinked({ targetEnvironmentId: box.environmentId, slot: providerSlot }, owner)
          .pipe(
            Effect.provide(
              Logger.layer(
                [
                  // As a log line is written, and the cause in full: an error's message is not
                  // enumerable, so serializing the entry alone would miss one.
                  Logger.map(Logger.formatLogFmt, (line) => logs.push(line)),
                  Logger.make(({ cause }) => {
                    logs.push(Cause.pretty(cause));
                  }),
                ],
                { mergeWithExisting: false },
              ),
            ),
          );
        // The value did leave, and the failure held it.
        expect(sent.some((request) => request.body.includes(SECRET))).toBe(true);
        expect(result).toEqual({ outcome: "refused", reason });
        expect(JSON.stringify(result)).not.toContain(SECRET);
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.join("\n")).not.toContain(SECRET);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses before reading the key without a usable full-access link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const a = yield* makeLaptop();
      yield* seedClaude(a.settings, SECRET);
      yield* seedClaude(b.settings, undefined);
      const input = { targetEnvironmentId: box.environmentId, slot: providerSlot };

      expect(yield* a.copy.copyToLinked(input, owner)).toEqual({
        outcome: "refused",
        reason: "no_link",
      });
      yield* linkTo(a.links, b, "auto");
      expect(yield* a.copy.copyToLinked(input, owner)).toEqual({
        outcome: "refused",
        reason: "link_not_full_access",
      });
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("asks nothing of a box from before copies, or for a slot with no saved key", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox(descriptorOf("environment-box", "Box"));
      const sent: Array<Sent> = [];
      const a = yield* makeLaptop(sent);
      yield* linkTo(a.links, b, "full-access");
      const input = { targetEnvironmentId: box.environmentId, slot: providerSlot };

      // A reference copies through the ordinary settings, not here.
      yield* a.settings.updateProviderInstance({
        operation: "upsert",
        instanceId: claudeId,
        instance: {
          driver: claude,
          environment: [
            {
              name: "ANTHROPIC_API_KEY",
              value: {
                provider: SecretProviderId.make("personal"),
                reference: "op://Private/Anthropic/key",
              },
              sensitive: true,
            },
          ],
        },
      });
      expect(yield* a.copy.copyToLinked(input, owner)).toEqual({
        outcome: "refused",
        reason: "source_not_stored",
      });

      yield* seedClaude(a.settings, SECRET);
      expect(yield* a.copy.copyToLinked(input, owner)).toEqual({
        outcome: "refused",
        reason: "unsupported",
      });
      expect(sent.some((request) => request.url.endsWith("/api/peer-link/settings-secret"))).toBe(
        false,
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("only a full-access link's own session, never a browser, reaches the box's route", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "full-access");
      const linkToken = (yield* a.links.resolve(box.environmentId)).token;
      const ownerSession = yield* b.auth.issueSession({ scopes: AuthStandardClientScopes });
      const post = (bearer: string | undefined, headers: Record<string, string> = {}) =>
        HttpClient.execute(
          HttpClientRequest.post(`${b.url}/api/peer-link/settings-secret`).pipe(
            HttpClientRequest.setHeaders({
              ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
              ...headers,
            }),
            HttpClientRequest.bodyJsonUnsafe({
              slot: providerSlot,
              destination: null,
              replace: false,
              scopes: AuthStandardClientScopes,
            }),
          ),
        ).pipe(
          Effect.flatMap((response) =>
            response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
          ),
          Effect.provide(FetchHttpClient.layer),
        );

      expect((yield* post(linkToken, { origin: "https://example.com" })).status).toBe(403);
      expect((yield* post(undefined)).status).toBe(401);
      expect((yield* post(ownerSession.token)).status).toBe(401);
      // An agent's thread credential, which a link-started agent holds too, is not a session.
      const registry = yield* McpSessionRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(box.environmentId),
            getDescriptor: Effect.succeed(box),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.build,
      );
      const thread = yield* Context.get(registry, McpSessionRegistry.McpSessionRegistry).issue({
        threadId: ThreadId.make("thread:box-link-started"),
        providerInstanceId: claudeId,
      });
      expect((yield* post(thread.config.authorizationHeader.slice("Bearer ".length))).status).toBe(
        401,
      );
      const answered = yield* post(linkToken);
      expect(answered.status).toBe(200);
      expect(JSON.parse(answered.text)).toEqual({ outcome: "refused", reason: "missing_slot" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

// The receiving side, called directly: every refusal and outcome.

const fullLink: EnvironmentAuth.McpClientSession = {
  sessionId: AuthSessionId.make("link-session"),
  label: "T3 Code · Laptop",
  access: "full-access",
  peerLink: true,
};

const request = (
  overrides: Partial<PeerLinkSettingsSecretRequest> = {},
): PeerLinkSettingsSecretRequest => ({
  slot: providerSlot,
  destination: null,
  replace: false,
  scopes: AuthStandardClientScopes,
  ...overrides,
});

interface ReceiverCase {
  readonly name: string;
  readonly caller?: EnvironmentAuth.McpClientSession;
  readonly request?: PeerLinkSettingsSecretRequest;
  readonly headers?: Record<string, string>;
  readonly policy?: ManagedPolicySummary;
  /** What the box holds at the slot before: nothing, an empty instance, or its own key. */
  readonly holds?: "no-instance" | "empty" | "own";
  readonly expected: object;
  /** The box's value afterwards. */
  readonly after?: string | undefined;
}

const receiverCases: ReadonlyArray<ReceiverCase> = [
  {
    name: "Linked environments off by an administrator",
    policy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { linkedEnvironments: false },
    },
    expected: { outcome: "refused", reason: "disabled" },
  },
  {
    name: "an outside agent at full access",
    caller: { ...fullLink, peerLink: false },
    expected: { outcome: "refused", reason: "not_a_full_access_link" },
  },
  {
    name: "a link below full access",
    caller: { ...fullLink, access: "auto" },
    expected: { outcome: "refused", reason: "not_a_full_access_link" },
  },
  {
    name: "a full-access link under an administrator's ceiling",
    policy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { maxRuntimeMode: "auto" },
    },
    expected: { outcome: "refused", reason: "not_a_full_access_link" },
  },
  {
    name: "a client without providers:manage where it asked",
    request: request({
      scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthProvidersManageScope),
      value: Redacted.make(SECRET),
    }),
    expected: { outcome: "refused", reason: "scopes" },
  },
  {
    name: "a request through a Cloudflare edge",
    headers: { "cf-ray": "8f2c1d-IAD" },
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "refused", reason: "relay_address" },
  },
  {
    name: "a request to its own T3 Connect hostname",
    headers: { host: "prod-0a1b2c.t3-tunnel.example" },
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "refused", reason: "relay_address" },
  },
  {
    name: "a slot whose instance runs another driver",
    request: request({
      slot: { ...providerSlot, driver: ProviderDriverKind.make("codex") },
      value: Redacted.make(SECRET),
    }),
    expected: { outcome: "refused", reason: "missing_slot" },
  },
  {
    name: "no instance there",
    holds: "no-instance",
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "refused", reason: "missing_slot" },
  },
  {
    name: "a key bound to another address there",
    request: request({ destination: "https://elsewhere.example/v1", value: Redacted.make(SECRET) }),
    expected: { outcome: "refused", reason: "destination_mismatch" },
  },
  {
    name: "a slot an administrator locks",
    policy: { organization: "Example Corp", lockedSettings: ["providerInstances"] },
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "refused", reason: "policy_locked" },
  },
  { name: "a check, without the value", expected: { outcome: "ready" }, after: undefined },
  {
    name: "its own key, without replace",
    holds: "own",
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "exists" },
    after: OTHER,
  },
  {
    name: "its own key, with replace",
    holds: "own",
    request: request({ replace: true, value: Redacted.make(SECRET) }),
    expected: { outcome: "copied" },
    after: SECRET,
  },
  {
    name: "an empty slot",
    request: request({ value: Redacted.make(SECRET) }),
    expected: { outcome: "copied" },
    after: SECRET,
  },
];

it.effect.each(receiverCases)("the box answers $name", (row) =>
  Effect.gen(function* () {
    const settingsContext = yield* Layer.build(ServerSettings.layerTest({}, row.policy));
    const settings = Context.get(settingsContext, ServerSettings.ServerSettingsService);
    if (row.holds !== "no-instance") {
      yield* seedClaude(settings, row.holds === "own" ? OTHER : undefined);
    }
    const receiver = Context.get(
      yield* PeerSettingsSecretCopy.layerReceiver.pipe(
        Layer.provide(Layer.succeedContext(settingsContext)),
        Layer.provide(
          Layer.mock(CloudLink.CloudLink)({
            linkState: () =>
              Effect.succeed({
                linked: true,
                cloudUserId: null,
                relayUrl: null,
                relayIssuer: null,
                publishAgentActivity: false,
                tunnelHostname: "prod-0a1b2c.t3-tunnel.example",
              }),
          }),
        ),
        Layer.build,
      ),
      PeerSettingsSecretCopy.PeerSettingsSecretReceiver,
    );
    const response = yield* receiver.receive(
      row.caller ?? fullLink,
      row.request ?? request(),
      Headers.fromInput({ host: "192.168.1.20:3773", ...row.headers }),
    );
    expect(response).toEqual(row.expected);
    expect(JSON.stringify(response)).not.toContain(SECRET);
    if ("after" in row) {
      expect(slotCases[0]!.read(yield* settings.getSettings)).toBe(row.after);
    }
  }).pipe(Effect.scoped),
);
