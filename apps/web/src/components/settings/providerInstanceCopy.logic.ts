import {
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";

import { managedInstanceLocks, type ManagedInstanceLocks } from "../../state/managedPolicy";

/** One row of a provider instance's card that the user can apply to the other machines. */
export type ProviderInstanceFieldId =
  | "enabled"
  | "displayName"
  | "usageAccess"
  | "variables"
  | `config:${string}`
  | `environment:${string}`;

export const configFieldId = (key: string): ProviderInstanceFieldId => `config:${key}`;
export const environmentFieldId = (name: string): ProviderInstanceFieldId => `environment:${name}`;

export interface ProviderInstanceCopyShape {
  /** Config keys the driver keeps in the secret store, with the label the toast names them by. */
  readonly secretConfigLabels: ReadonlyMap<string, string>;
  /** Variables with a row of their own; the Variables row covers every other one. */
  readonly dedicatedVariableNames: ReadonlySet<string>;
}

/** A value the server keeps in its secret store; clients only see that it is set. */
export interface StoredSecret {
  readonly kind: "config" | "environment";
  readonly name: string;
}

/**
 * Keys the user just entered or cleared, as `config:<key>` or `environment:<name>`. The edit
 * decides their value, so a write carries it like any other value instead of keeping what a
 * machine stores.
 */
export type EditedSecrets = ReadonlySet<string>;

const NO_EDITED_SECRETS: EditedSecrets = new Set();

export interface ProviderInstanceCopyPlan {
  /** The target's instance once the field is copied. */
  readonly instance: ProviderInstanceConfig;
  readonly changed: boolean;
  /** Stored secrets of the source that the copy cannot carry over. */
  readonly storedSecrets: ReadonlyArray<StoredSecret>;
}

/** Mirrors the server: a sensitive value counts as stored when redacted, or set and non-empty. */
const isStoredVariable = (variable: ProviderInstanceEnvironmentVariable): boolean =>
  variable.valueRedacted === true ||
  (variable.sensitive && typeof variable.value === "string" && variable.value !== "");

/** A sensitive variable with no value and nothing stored: the server treats it as absent. */
const isEmptySecret = (variable: ProviderInstanceEnvironmentVariable): boolean =>
  variable.sensitive && variable.value === "" && variable.valueRedacted !== true;

function readConfig(instance: ProviderInstanceConfig): Record<string, unknown> {
  return instance.config !== null && typeof instance.config === "object"
    ? (instance.config as Record<string, unknown>)
    : {};
}

const isStoredConfigValue = (shape: ProviderInstanceCopyShape, key: string, value: unknown) =>
  shape.secretConfigLabels.has(key) && typeof value === "string" && value.length > 0;

function withFields(
  instance: ProviderInstanceConfig,
  fields: Readonly<Record<string, unknown>>,
): ProviderInstanceConfig {
  const next: Record<string, unknown> = { ...instance };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as ProviderInstanceConfig;
}

function withConfigValue(instance: ProviderInstanceConfig, key: string, value: unknown) {
  const config = { ...readConfig(instance) };
  if (value === undefined) delete config[key];
  else config[key] = value;
  return withFields(instance, { config: Object.keys(config).length > 0 ? config : undefined });
}

function withEnvironment(
  instance: ProviderInstanceConfig,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
) {
  return withFields(instance, { environment: environment.length > 0 ? environment : undefined });
}

const sharedVariable = ({
  name,
  value,
  sensitive,
}: ProviderInstanceEnvironmentVariable): ProviderInstanceEnvironmentVariable => ({
  name,
  value,
  sensitive,
});

function copyDedicatedVariable(
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  name: string,
  edited: EditedSecrets,
): { readonly instance: ProviderInstanceConfig; readonly stored: ReadonlyArray<StoredSecret> } {
  // The server fills the last variable of a name.
  const found = source.environment?.findLast((variable) => variable.name === name);
  const sourceVariable = found !== undefined && isEmptySecret(found) ? undefined : found;
  const targetEnvironment = target.environment ?? [];
  if (
    sourceVariable !== undefined &&
    isStoredVariable(sourceVariable) &&
    !edited.has(`environment:${name}`)
  ) {
    return { instance: target, stored: [{ kind: "environment", name }] };
  }
  const targetVariable = targetEnvironment.findLast((variable) => variable.name === name);
  if (sourceVariable === undefined) {
    // A stored secret stays on the target: nothing here says to erase it.
    return {
      instance:
        targetVariable === undefined ||
        (isStoredVariable(targetVariable) && !edited.has(`environment:${name}`))
          ? target
          : withEnvironment(
              target,
              targetEnvironment.filter((variable) => variable.name !== name),
            ),
      stored: [],
    };
  }
  const copied = sharedVariable(sourceVariable);
  return {
    instance: withEnvironment(
      target,
      targetVariable === undefined
        ? [...targetEnvironment, copied]
        : targetEnvironment.map((variable) => (variable.name === name ? copied : variable)),
    ),
    stored: [],
  };
}

function copyGenericVariables(
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  shape: ProviderInstanceCopyShape,
  edited: EditedSecrets,
) {
  const generic = (instance: ProviderInstanceConfig) =>
    (instance.environment ?? []).filter(
      (variable) => !shape.dedicatedVariableNames.has(variable.name),
    );
  const isStored = (variable: ProviderInstanceEnvironmentVariable) =>
    isStoredVariable(variable) && !edited.has(`environment:${variable.name}`);
  const sourceGeneric = generic(source);
  const copied = sourceGeneric.filter(
    (variable) => !isStored(variable) && !isEmptySecret(variable),
  );
  const copiedNames = new Set(copied.map((variable) => variable.name));
  const keptSecrets = generic(target).filter(
    (variable) =>
      isStoredVariable(variable) &&
      !copiedNames.has(variable.name) &&
      !edited.has(`environment:${variable.name}`),
  );
  const dedicated = (target.environment ?? []).filter((variable) =>
    shape.dedicatedVariableNames.has(variable.name),
  );
  return {
    instance: withEnvironment(target, [
      ...dedicated,
      ...copied.map(sharedVariable),
      ...keptSecrets,
    ]),
    stored: sourceGeneric
      .filter(isStored)
      .map((variable): StoredSecret => ({ kind: "environment", name: variable.name })),
  };
}

const isPresent = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0) &&
  !(typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, entry]) => [key, canonical(entry)] as const)
      .filter(([, entry]) => isPresent(entry))
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

/**
 * Whether `left` and `right` agree on `keys`. Empty and missing values mean the same, and
 * variables have no order. A copy only ever rewrites the keys it names, so no other key is read.
 */
function sameKeys(
  left: ProviderInstanceConfig,
  right: ProviderInstanceConfig,
  keys: ReadonlyArray<keyof ProviderInstanceConfig>,
): boolean {
  const normalize = (instance: ProviderInstanceConfig) =>
    JSON.stringify(
      canonical(
        Object.fromEntries(
          keys.map((key) => [
            key,
            key === "environment"
              ? instance.environment?.toSorted((a, b) => a.name.localeCompare(b.name))
              : instance[key],
          ]),
        ),
      ),
    );
  return normalize(left) === normalize(right);
}

/** What `target` becomes when `field` takes `source`'s value; stored secrets are left out. */
export function planProviderInstanceCopy(
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  field: ProviderInstanceFieldId,
  shape: ProviderInstanceCopyShape,
  edited: EditedSecrets = NO_EDITED_SECRETS,
): ProviderInstanceCopyPlan {
  const finish = (
    instance: ProviderInstanceConfig,
    keys: ReadonlyArray<keyof ProviderInstanceConfig>,
    storedSecrets: ReadonlyArray<StoredSecret> = [],
  ): ProviderInstanceCopyPlan => ({
    instance,
    changed: instance !== target && !sameKeys(instance, target, keys),
    storedSecrets,
  });
  if (field === "enabled") {
    const enabled = resolveProviderInstanceEnabled(source);
    if (enabled === resolveProviderInstanceEnabled(target)) {
      return { instance: target, changed: false, storedSecrets: [] };
    }
    // A config-level flag would override the instance's, so it follows along.
    const config = readConfig(target);
    return {
      instance: withFields(
        typeof config.enabled === "boolean" ? withConfigValue(target, "enabled", enabled) : target,
        { enabled },
      ),
      changed: true,
      storedSecrets: [],
    };
  }
  if (field === "displayName") {
    return finish(
      withFields(target, { displayName: source.displayName, accentColor: source.accentColor }),
      ["displayName", "accentColor"],
    );
  }
  if (field === "usageAccess") {
    return finish(withFields(target, { usageAccess: source.usageAccess }), ["usageAccess"]);
  }
  if (field === "variables") {
    const { instance, stored } = copyGenericVariables(source, target, shape, edited);
    return finish(instance, ["environment"], stored);
  }
  if (field.startsWith("environment:")) {
    const { instance, stored } = copyDedicatedVariable(
      source,
      target,
      field.slice("environment:".length),
      edited,
    );
    return finish(instance, ["environment"], stored);
  }
  const key = field.slice("config:".length);
  const value = readConfig(source)[key];
  if (isStoredConfigValue(shape, key, value) && !edited.has(field)) {
    return finish(target, [], [{ kind: "config", name: key }]);
  }
  // A stored secret on the target stays when the source has nothing to give it. The server writes
  // "" into cleared secret fields, so empty counts as nothing.
  return finish(
    (value === undefined || value === "") &&
      !edited.has(field) &&
      isStoredConfigValue(shape, key, readConfig(target)[key])
      ? target
      : withConfigValue(target, key, value),
    ["config"],
  );
}

function hasStoredSecret(
  instance: ProviderInstanceConfig,
  secret: StoredSecret,
  shape: ProviderInstanceCopyShape,
): boolean {
  return secret.kind === "config"
    ? isStoredConfigValue(shape, secret.name, readConfig(instance)[secret.name])
    : (instance.environment ?? []).some(
        (variable) => variable.name === secret.name && isStoredVariable(variable),
      );
}

/** Whether copying `field` also sends a key `source` keeps in its secret store. */
export function providerInstanceFieldStoresSecret(
  source: ProviderInstanceConfig,
  field: ProviderInstanceFieldId,
  shape: ProviderInstanceCopyShape,
): boolean {
  return (
    planProviderInstanceCopy(source, { driver: source.driver }, field, shape).storedSecrets.length >
    0
  );
}

/** Whether `target` would change, or lacks a key `source` stores, were `field` copied onto it. */
function providerInstanceFieldDiffers(
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  field: ProviderInstanceFieldId,
  shape: ProviderInstanceCopyShape,
): boolean {
  const plan = planProviderInstanceCopy(source, target, field, shape);
  return (
    plan.changed || plan.storedSecrets.some((secret) => !hasStoredSecret(target, secret, shape))
  );
}

/**
 * Whether the machines disagree on a field, answered once per field however often it is asked.
 * Redacted keys cannot be compared, so keys count as mixed only where some machine lacks one.
 */
export function createProviderInstanceMixed(
  shown: ProviderInstanceConfig,
  machines: ReadonlyArray<Pick<ProviderInstanceCopyTarget, "instance">>,
  shape: ProviderInstanceCopyShape,
): (field: ProviderInstanceFieldId) => boolean {
  const answers = new Map<ProviderInstanceFieldId, boolean>();
  return (field) => {
    const known = answers.get(field);
    if (known !== undefined) return known;
    const mixed = machines.some(
      ({ instance }) =>
        providerInstanceFieldDiffers(shown, instance, field, shape) ||
        providerInstanceFieldDiffers(instance, shown, field, shape),
    );
    answers.set(field, mixed);
    return mixed;
  };
}

/** Keys `next` holds in plain text that `shown` did not, and keys `shown` stores that `next` dropped. */
function providerInstanceEditedSecrets(
  shown: ProviderInstanceConfig,
  next: ProviderInstanceConfig,
  shape: ProviderInstanceCopyShape,
): EditedSecrets {
  const edited = new Set<string>();
  const shownConfig = readConfig(shown);
  const nextConfig = readConfig(next);
  for (const key of shape.secretConfigLabels.keys()) {
    const value = nextConfig[key];
    if (value === shownConfig[key]) continue;
    if (
      isStoredConfigValue(shape, key, value) ||
      isStoredConfigValue(shape, key, shownConfig[key])
    ) {
      edited.add(`config:${key}`);
    }
  }
  const nextNames = new Set((next.environment ?? []).map((variable) => variable.name));
  for (const variable of shown.environment ?? []) {
    if (isStoredVariable(variable) && !nextNames.has(variable.name)) {
      edited.add(`environment:${variable.name}`);
    }
  }
  for (const variable of next.environment ?? []) {
    if (variable.valueRedacted === true || !isStoredVariable(variable)) continue;
    const before = shown.environment?.findLast((candidate) => candidate.name === variable.name);
    if (before === undefined || before.valueRedacted === true || before.value !== variable.value) {
      edited.add(`environment:${variable.name}`);
    }
  }
  return edited;
}

/** The fields an edit from `shown` to `next` changed, with the keys it entered or cleared. */
export function providerInstanceChangedFields(
  shown: ProviderInstanceConfig,
  next: ProviderInstanceConfig,
  shape: ProviderInstanceCopyShape,
): { readonly fields: ReadonlyArray<ProviderInstanceFieldId>; readonly edited: EditedSecrets } {
  const edited = providerInstanceEditedSecrets(shown, next, shape);
  const configKeys = new Set([...Object.keys(readConfig(shown)), ...Object.keys(readConfig(next))]);
  const dedicatedNames = [...(shown.environment ?? []), ...(next.environment ?? [])]
    .map((variable) => variable.name)
    .filter((name) => shape.dedicatedVariableNames.has(name));
  const candidates: ProviderInstanceFieldId[] = [
    "enabled",
    "displayName",
    "usageAccess",
    "variables",
    ...[...configKeys].map(configFieldId),
    ...[...new Set(dedicatedNames)].map(environmentFieldId),
  ];
  return {
    fields: candidates.filter(
      (field) => planProviderInstanceCopy(next, shown, field, shape, edited).changed,
    ),
    edited,
  };
}

/** Whether the target's administrator pins what this copy would write. */
export function providerInstanceFieldLocked(
  locks: ManagedInstanceLocks | undefined,
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  field: ProviderInstanceFieldId,
  shape: ProviderInstanceCopyShape,
): boolean {
  if (locks === undefined) return false;
  if (field.startsWith("config:")) return locks.configKeys.has(field.slice("config:".length));
  if (field.startsWith("environment:")) {
    return locks.wholeEnvironment || locks.environmentNames.has(field.slice("environment:".length));
  }
  if (field !== "variables") return false;
  const names = [...(source.environment ?? []), ...(target.environment ?? [])]
    .filter((variable) => !shape.dedicatedVariableNames.has(variable.name))
    .map((variable) => variable.name);
  return locks.wholeEnvironment || names.some((name) => locks.environmentNames.has(name));
}

export interface ProviderInstanceCopyEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: Parameters<typeof supportsSharedSettingsSync>[0]["connection"];
  readonly serverConfig: {
    readonly settings: Pick<ServerSettings, "providerInstances">;
    readonly managedPolicy?: ManagedPolicySummary | undefined;
  } | null;
}

export interface ProviderInstanceCopyTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly instance: ProviderInstanceConfig;
  /** False for a default instance that only runs live: there is no saved entry to send a key to. */
  readonly saved: boolean;
  readonly locks: ManagedInstanceLocks | undefined;
}

/**
 * The other connected environments that have this instance with the same driver, and the ones
 * that lack it. `hasLiveProvider` covers a default instance with no saved entry.
 */
export function resolveProviderInstanceCopyTargets(
  environments: ReadonlyArray<ProviderInstanceCopyEnvironment>,
  source: {
    /** Null includes every machine. */
    readonly environmentId: EnvironmentId | null;
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  },
  hasLiveProvider: (environmentId: EnvironmentId) => boolean,
): {
  readonly targets: ReadonlyArray<ProviderInstanceCopyTarget>;
  readonly lacking: ReadonlyArray<string>;
} {
  const targets: ProviderInstanceCopyTarget[] = [];
  const lacking: string[] = [];
  for (const environment of environments) {
    const { serverConfig } = environment;
    if (environment.environmentId === source.environmentId || serverConfig === null) continue;
    if (!supportsSharedSettingsSync(environment)) continue;
    const saved = serverConfig.settings.providerInstances[source.instanceId];
    if (saved !== undefined && saved.driver !== source.driver) {
      lacking.push(environment.label);
    } else if (saved !== undefined || hasLiveProvider(environment.environmentId)) {
      targets.push({
        environmentId: environment.environmentId,
        label: environment.label,
        instance: saved ?? { driver: source.driver },
        saved: saved !== undefined,
        locks: managedInstanceLocks(serverConfig.managedPolicy, source.driver),
      });
    } else {
      lacking.push(environment.label);
    }
  }
  return { targets, lacking };
}
