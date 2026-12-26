import { EasDeviceHostConfig, SimlockDeviceHostConfig } from "@t3tools/contracts/device";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  AntigravitySettings,
  ClaudeSettings,
  CloudSpeechCredentials,
  CodexSettings,
  TextGeneratorConfig,
  UsageLimitSourceConfig,
  secretSettingsFields,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  type SettingsSecretValue,
  isSecretReference,
} from "@t3tools/contracts/settingsSecretValue";
import type { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as Predicate from "effect/Predicate";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { kiroClient } from "@t3tools/provider-kiro/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";
import type { SettingsSecretCopySlot } from "@t3tools/contracts/settingsSecretCopy";
import {
  readSecretFieldValues,
  SOURCE_CONTROL_HOST_SECRET_FIELDS,
  sourceControlHostSecretName,
  writeSecretFieldValues,
} from "./sourceControl/sourceControlHostSecrets.ts";
import { mcpServerSecretName } from "./mcpServerSecrets.ts";

export const SECRET_REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

const providerSecretFields = new Map([
  ["codex", secretSettingsFields(CodexSettings)],
  ["claudeAgent", secretSettingsFields(ClaudeSettings)],
  ["antigravity", secretSettingsFields(AntigravitySettings)],
  ...[cursorClient, kiroClient, museClient, openCodeClient, piClient, acpRegistryClient].map(
    (definition) =>
      [definition.driverKind, secretSettingsFields(definition.settingsSchema)] as const,
  ),
]);
const usageLimitSecretFields = secretSettingsFields(UsageLimitSourceConfig);
const textGeneratorSecretFields = secretSettingsFields(TextGeneratorConfig);
const voiceSecretFields = secretSettingsFields(CloudSpeechCredentials);
const easDeviceHostSecretFields = secretSettingsFields(EasDeviceHostConfig);
const simlockDeviceHostSecretFields = secretSettingsFields(SimlockDeviceHostConfig);
const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

const providerEnvironmentSecretName = (instanceId: string, name: string) =>
  `provider-env-${encode(instanceId)}-${encode(name)}`;
const providerConfigSecretName = (instanceId: string, driver: string, field: string) =>
  `provider-config-${encode(instanceId)}-${encode(driver)}-${encode(field)}`;
const textGeneratorSecretName = (id: string, field: string) =>
  `text-generator-${encode(id)}-${encode(field)}`;

export interface SettingsSecret {
  readonly secretName: string;
  readonly kind: "field" | "environment";
  readonly value: string;
  readonly redacted: boolean;
  readonly sensitive: boolean;
  readonly providerInstanceId?: string;
  readonly environmentVariable?: string;
}

type SecretValue = Pick<SettingsSecret, "value" | "redacted">;
type SecretSlotName = (field: string, serverHost: string | null) => string;
type SecretFieldsMapper = (
  fields: Readonly<Record<string, unknown>>,
  secretFields: ReadonlyArray<string>,
  name: SecretSlotName,
) => Record<string, unknown>;
type ProviderEnvironment = NonNullable<ProviderInstanceConfig["environment"]>;

export function mapSettingsSecrets(
  settings: ServerSettings,
  map: (secret: SettingsSecret) => SecretValue,
): ServerSettings {
  const mapFields: SecretFieldsMapper = (fields, secretFields, name) => {
    const next = { ...fields };
    for (const field of secretFields) {
      if (!(field in next) || isSecretReference(next[field])) continue;
      next[field] = writeSecretFieldValues(
        next[field],
        readSecretFieldValues(next[field]).map(([serverHost, value]) => {
          const result = map({
            secretName: name(field, serverHost),
            kind: "field",
            value,
            redacted: value === SECRET_REDACTED,
            sensitive: true,
          });
          return [serverHost, result.redacted ? SECRET_REDACTED : result.value] as const;
        }),
      );
    }
    return next;
  };

  return mapSecretFieldGroups(settings, mapFields, (instanceId, environment) =>
    environment.map((variable) => {
      const { valueRedacted: _omit, ...rest } = variable;
      // A secret reference is not itself secret; storage sees the value cleared.
      const reference = typeof variable.value === "string" ? undefined : variable.value;
      const result = map({
        secretName: providerEnvironmentSecretName(instanceId, variable.name),
        kind: "environment",
        value: typeof variable.value === "string" ? variable.value : "",
        redacted: reference === undefined && variable.valueRedacted === true,
        sensitive: variable.sensitive,
        providerInstanceId: instanceId,
        environmentVariable: variable.name,
      });
      if (reference !== undefined) return { ...rest, value: reference };
      return {
        ...rest,
        value: result.value,
        ...(result.redacted ? { valueRedacted: true } : {}),
      };
    }),
  );
}

/**
 * Maps each value a secret field holds, literal or reference, with the secret name of its slot.
 * Provider environment variables are left as they are.
 */
export function mapSettingsSecretValues(
  settings: ServerSettings,
  map: (value: SettingsSecretValue, secretName: string) => SettingsSecretValue,
): ServerSettings {
  const mapValue = (value: unknown, secretName: string) =>
    typeof value === "string" || isSecretReference(value) ? map(value, secretName) : value;
  return mapSecretFieldGroups(settings, (fields, secretFields, name) => {
    const next = { ...fields };
    for (const field of secretFields) {
      if (!(field in next)) continue;
      const value = next[field];
      next[field] =
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        !isSecretReference(value)
          ? Object.fromEntries(
              Object.entries(value).map(([serverHost, entry]) => [
                serverHost,
                mapValue(entry, name(field, serverHost.trim().toLowerCase())),
              ]),
            )
          : mapValue(value, name(field, null));
    }
    return next;
  });
}

function mapSecretFieldGroups(
  settings: ServerSettings,
  mapFields: SecretFieldsMapper,
  mapEnvironment: (instanceId: string, environment: ProviderEnvironment) => ProviderEnvironment = (
    _instanceId,
    environment,
  ) => environment,
): ServerSettings {
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => {
      const config = instance.config;
      return [
        instanceId,
        {
          ...instance,
          ...(config !== null && typeof config === "object" && !Array.isArray(config)
            ? {
                config: mapFields(
                  config as Record<string, unknown>,
                  providerSecretFields.get(instance.driver) ?? [],
                  (field, serverHost) =>
                    providerConfigSecretName(instanceId, instance.driver, field) +
                    (serverHost === null ? "" : `-${encode(serverHost)}`),
                ),
              }
            : {}),
          ...(instance.environment
            ? { environment: mapEnvironment(instanceId, instance.environment) }
            : {}),
        },
      ];
    }),
  );

  const sourceControlHosts = Object.fromEntries(
    Object.entries(settings.sourceControlHosts).map(([kind, fields]) => [
      kind,
      mapFields(fields, SOURCE_CONTROL_HOST_SECRET_FIELDS.get(kind) ?? [], (field, serverHost) =>
        sourceControlHostSecretName({ kind, field, serverHost }),
      ),
    ]),
  ) as ServerSettings["sourceControlHosts"];

  const usageLimitSources = Object.fromEntries(
    Object.entries(settings.usageLimitSources).map(([id, source]) => [
      id,
      mapFields(
        source,
        usageLimitSecretFields,
        (field, serverHost) =>
          `usage-limit-source-${encode(id)}` +
          (field === "managementKey" && serverHost === null
            ? ""
            : `-${encode(field)}${serverHost === null ? "" : `-${encode(serverHost)}`}`),
      ),
    ]),
  ) as ServerSettings["usageLimitSources"];

  const textGenerators = Object.fromEntries(
    Object.entries(settings.textGenerators).map(([id, generator]) => [
      id,
      mapFields(
        generator,
        textGeneratorSecretFields,
        (field, serverHost) =>
          textGeneratorSecretName(id, field) +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ),
    ]),
  ) as ServerSettings["textGenerators"];

  const easDeviceHosts = settings.easDeviceHosts.map(
    (host) =>
      mapFields(
        host,
        easDeviceHostSecretFields,
        (field, serverHost) =>
          `device-host-${encode(host.id)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ) as EasDeviceHostConfig,
  );

  // Its own prefix: an Expo and a Simlock host may share an id.
  const simlockDeviceHosts = settings.simlockDeviceHosts.map(
    (host) =>
      mapFields(
        host,
        simlockDeviceHostSecretFields,
        (field, serverHost) =>
          `simlock-device-host-${encode(host.id)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      ) as SimlockDeviceHostConfig,
  );

  return {
    ...settings,
    cloudSpeechCredentials: mapFields(
      settings.cloudSpeechCredentials,
      voiceSecretFields,
      (provider) => `voice-cloud-${provider}`,
    ) as ServerSettings["cloudSpeechCredentials"],
    providerInstances,
    sourceControlHosts,
    usageLimitSources,
    textGenerators,
    easDeviceHosts,
    simlockDeviceHosts,
  };
}

/**
 * `next` with every secret reference to a secret provider that `current` has and `next` dropped
 * unset: a credential field becomes empty, and a provider variable holding one is removed.
 */
export function withoutRemovedSecretProviderReferences(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const removed = new Set(
    Object.keys(current.secretProviders).filter((id) => !Object.hasOwn(next.secretProviders, id)),
  );
  if (removed.size === 0) return next;
  const isRemoved = (value: unknown) => isSecretReference(value) && removed.has(value.provider);
  const fields = mapSettingsSecretValues(next, (value) => (isRemoved(value) ? "" : value));
  return {
    ...fields,
    providerInstances: Object.fromEntries(
      Object.entries(fields.providerInstances).map(([instanceId, instance]) => [
        instanceId,
        instance.environment?.some((variable) => isRemoved(variable.value))
          ? {
              ...instance,
              environment: instance.environment.filter((variable) => !isRemoved(variable.value)),
            }
          : instance,
      ]),
    ),
  };
}

/** A URL in the form two spellings of one address share: `URL` normalization, no trailing slash on the path. */
const destination = (url: unknown) => {
  if (typeof url !== "string" || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.href;
};

/** Per provider driver, the config field holding a secret and the one naming where it is sent. */
const providerSecretDestinations = new Map<string, readonly [secret: string, url: string]>([
  [openCodeClient.driverKind, ["serverPassword", "serverUrl"]],
]);

/**
 * `next` with a kept secret cleared when the address it is sent to changed: a saved secret goes
 * only to the address it was saved for. A newly entered secret stays.
 */
export function withoutRedirectedSecrets(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const kept = (secret: unknown, saved: unknown) =>
    secret === SECRET_REDACTED ||
    (isSecretReference(secret) &&
      isSecretReference(saved) &&
      secret.provider === saved.provider &&
      secret.reference === saved.reference);
  const rebound = <T extends object>(
    entry: T,
    previous: object | null | undefined,
    secret: string,
    url: string,
  ): T => {
    if (previous === null || previous === undefined) return entry;
    const fields = entry as Readonly<Record<string, unknown>>;
    const saved = previous as Readonly<Record<string, unknown>>;
    return destination(saved[url]) !== destination(fields[url]) &&
      kept(fields[secret], saved[secret])
      ? { ...entry, [secret]: "" }
      : entry;
  };
  const simlockHosts = new Map(current.simlockDeviceHosts.map((host) => [host.id, host]));
  return {
    ...next,
    providerInstances: Object.fromEntries(
      Object.entries(next.providerInstances).map(([instanceId, instance]) => {
        const fields = providerSecretDestinations.get(instance.driver);
        const previous = current.providerInstances[instanceId as ProviderInstanceId];
        return [
          instanceId,
          fields !== undefined &&
          previous?.driver === instance.driver &&
          Predicate.isObject(instance.config) &&
          Predicate.isObject(previous.config)
            ? { ...instance, config: rebound(instance.config, previous.config, ...fields) }
            : instance,
        ];
      }),
    ) as ServerSettings["providerInstances"],
    usageLimitSources: Object.fromEntries(
      Object.entries(next.usageLimitSources).map(([id, source]) => [
        id,
        rebound(
          source,
          current.usageLimitSources[id as UsageLimitSourceId],
          "managementKey",
          "url",
        ),
      ]),
    ) as ServerSettings["usageLimitSources"],
    textGenerators: Object.fromEntries(
      Object.entries(next.textGenerators).map(([id, generator]) => [
        id,
        rebound(generator, current.textGenerators[id as ProviderInstanceId], "apiKey", "baseUrl"),
      ]),
    ) as ServerSettings["textGenerators"],
    simlockDeviceHosts: next.simlockDeviceHosts.map((host) =>
      rebound(host, simlockHosts.get(host.id), "agentToken", "gatewayUrl"),
    ),
  };
}

/** What one slot holds in stored settings. */
export type SecretSlotHolding =
  | { readonly _tag: "none" }
  /** In the secret store. */
  | { readonly _tag: "stored" }
  /** A sensitive value still written in the settings, as a test or legacy file holds it. */
  | { readonly _tag: "inline"; readonly value: string }
  /** A variable not marked sensitive, so clients see it. */
  | { readonly _tag: "plain"; readonly value: string }
  | { readonly _tag: "reference" };

export interface SecretSlotLocation {
  readonly secretName: string;
  /** Where the slot's secret is sent, normalized; null when only this machine's processes get it. */
  readonly destination: string | null;
  readonly holding: SecretSlotHolding;
}

const destinationOf = (url: unknown) =>
  typeof url === "string" && url.length > 0 ? String(destination(url)) : null;

const holdingOfField = (value: unknown): SecretSlotHolding | undefined => {
  if (value === undefined || value === "") return { _tag: "none" };
  if (isSecretReference(value)) return { _tag: "reference" };
  if (value === SECRET_REDACTED) return { _tag: "stored" };
  if (typeof value === "string") return { _tag: "inline", value };
  // Values per server host are several slots, not one.
  return undefined;
};

const holdingOfVariable = (
  variable:
    | { readonly value: unknown; readonly sensitive: boolean; readonly valueRedacted?: boolean }
    | undefined,
): SecretSlotHolding => {
  if (variable === undefined) return { _tag: "none" };
  if (typeof variable.value !== "string") return { _tag: "reference" };
  if (!variable.sensitive) {
    return variable.value === "" ? { _tag: "none" } : { _tag: "plain", value: variable.value };
  }
  if (variable.value !== "") return { _tag: "inline", value: variable.value };
  return variable.valueRedacted === true ? { _tag: "stored" } : { _tag: "none" };
};

const configOf = (config: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(config) && !Array.isArray(config)
    ? (config as Readonly<Record<string, unknown>>)
    : {};

/**
 * Where `slot` sits in stored settings, under the names `mapSettingsSecrets` and the MCP
 * helpers store it by. "missing" when its owner (instance of that driver, generator, or server
 * of that transport) is not there; "unsupported" when the field is not one secret.
 */
export function locateSecretSlot(
  settings: ServerSettings,
  slot: SettingsSecretCopySlot,
): SecretSlotLocation | "missing" | "unsupported" {
  switch (slot.kind) {
    case "providerEnvironment": {
      const instance = settings.providerInstances[slot.providerInstanceId];
      if (instance === undefined || instance.driver !== slot.driver) return "missing";
      return {
        secretName: providerEnvironmentSecretName(slot.providerInstanceId, slot.name),
        destination: null,
        holding: holdingOfVariable(
          instance.environment?.findLast((variable) => variable.name === slot.name),
        ),
      };
    }
    case "providerConfig": {
      const instance = settings.providerInstances[slot.providerInstanceId];
      if (instance === undefined || instance.driver !== slot.driver) return "missing";
      if (!(providerSecretFields.get(instance.driver) ?? []).includes(slot.field)) {
        return "unsupported";
      }
      const config = configOf(instance.config);
      const holding = holdingOfField(config[slot.field]);
      if (holding === undefined) return "unsupported";
      const bound = providerSecretDestinations.get(instance.driver);
      return {
        secretName: providerConfigSecretName(slot.providerInstanceId, instance.driver, slot.field),
        destination: bound?.[0] === slot.field ? destinationOf(config[bound[1]]) : null,
        holding,
      };
    }
    case "textGenerator": {
      const generator = settings.textGenerators[slot.textGeneratorId];
      if (generator === undefined) return "missing";
      const holding = holdingOfField(generator.apiKey);
      if (holding === undefined) return "unsupported";
      return {
        secretName: textGeneratorSecretName(slot.textGeneratorId, slot.field),
        destination: destinationOf(generator.baseUrl),
        holding,
      };
    }
    case "mcpServer": {
      const transport = settings.mcpServers[slot.server]?.transport;
      if (transport === undefined) return "missing";
      if (transport.type !== (slot.variable === "header" ? "http" : "stdio")) return "missing";
      const variables = transport.type === "http" ? transport.headers : transport.env;
      return {
        secretName: mcpServerSecretName({
          owner: { kind: "environment" },
          server: slot.server,
          variableKind: slot.variable,
          variable: slot.name,
        }),
        destination: transport.type === "http" ? destinationOf(transport.url) : null,
        holding: holdingOfVariable(variables.findLast((variable) => variable.name === slot.name)),
      };
    }
  }
}

/** Replaces the last variable named `name`, or adds one: the slot's secret is the last one's. */
const withVariable = <V extends { readonly name: string }>(
  variables: ReadonlyArray<V>,
  name: string,
  row: V,
): ReadonlyArray<V> => {
  const index = variables.findLastIndex((variable) => variable.name === name);
  return index === -1 ? [...variables, row] : variables.with(index, row);
};

/**
 * `settings` with `value` typed in at a slot `locateSecretSlot` found, marked sensitive: saving
 * moves it to the secret store as any typed secret.
 */
export function withSecretSlotValue(
  settings: ServerSettings,
  slot: SettingsSecretCopySlot,
  value: string,
): ServerSettings {
  switch (slot.kind) {
    case "providerEnvironment":
    case "providerConfig": {
      const instance = settings.providerInstances[slot.providerInstanceId];
      if (instance === undefined) return settings;
      const next =
        slot.kind === "providerEnvironment"
          ? {
              ...instance,
              environment: withVariable(instance.environment ?? [], slot.name, {
                name: slot.name,
                value,
                sensitive: true,
              }),
            }
          : { ...instance, config: { ...configOf(instance.config), [slot.field]: value } };
      return {
        ...settings,
        providerInstances: { ...settings.providerInstances, [slot.providerInstanceId]: next },
      };
    }
    case "textGenerator": {
      const generator = settings.textGenerators[slot.textGeneratorId];
      if (generator === undefined) return settings;
      return {
        ...settings,
        textGenerators: {
          ...settings.textGenerators,
          [slot.textGeneratorId]: { ...generator, apiKey: value },
        },
      };
    }
    case "mcpServer": {
      const server = settings.mcpServers[slot.server];
      if (server === undefined) return settings;
      const row = { name: slot.name, value, sensitive: true };
      const transport =
        server.transport.type === "http"
          ? { ...server.transport, headers: withVariable(server.transport.headers, slot.name, row) }
          : { ...server.transport, env: withVariable(server.transport.env, slot.name, row) };
      return {
        ...settings,
        mcpServers: { ...settings.mcpServers, [slot.server]: { ...server, transport } },
      };
    }
  }
}

/** The settings path a managed policy would lock the slot at. */
export function secretSlotSettingsPath(slot: SettingsSecretCopySlot): string {
  switch (slot.kind) {
    case "providerEnvironment":
      return `providerInstances.${slot.providerInstanceId}.environment.${slot.name}`;
    case "providerConfig":
      return `providerInstances.${slot.providerInstanceId}.config.${slot.field}`;
    case "textGenerator":
      return `textGenerators.${slot.textGeneratorId}.${slot.field}`;
    case "mcpServer":
      return `mcpServers.${slot.server}`;
  }
}
