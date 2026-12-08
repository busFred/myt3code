import type {
  EnvironmentId,
  ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceEnvironmentVariable,
  ProviderInstanceId,
  ServerSettings,
} from "@t3tools/contracts";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";

import { managedInstanceLocks, type ManagedInstanceLocks } from "../../state/managedPolicy";

/** One row of a provider instance's card that the user can apply to the other machines. */
export type ProviderInstanceFieldId =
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
): { readonly instance: ProviderInstanceConfig; readonly stored: ReadonlyArray<StoredSecret> } {
  // The server fills the last variable of a name.
  const found = source.environment?.findLast((variable) => variable.name === name);
  const sourceVariable = found !== undefined && isEmptySecret(found) ? undefined : found;
  const targetEnvironment = target.environment ?? [];
  if (sourceVariable !== undefined && isStoredVariable(sourceVariable)) {
    return { instance: target, stored: [{ kind: "environment", name }] };
  }
  const targetVariable = targetEnvironment.findLast((variable) => variable.name === name);
  if (sourceVariable === undefined) {
    // A stored secret stays on the target: nothing here says to erase it.
    return {
      instance:
        targetVariable === undefined || isStoredVariable(targetVariable)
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
) {
  const generic = (instance: ProviderInstanceConfig) =>
    (instance.environment ?? []).filter(
      (variable) => !shape.dedicatedVariableNames.has(variable.name),
    );
  const sourceGeneric = generic(source);
  const copied = sourceGeneric.filter(
    (variable) => !isStoredVariable(variable) && !isEmptySecret(variable),
  );
  const copiedNames = new Set(copied.map((variable) => variable.name));
  const keptSecrets = generic(target).filter(
    (variable) => isStoredVariable(variable) && !copiedNames.has(variable.name),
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
      .filter(isStoredVariable)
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
    const { instance, stored } = copyGenericVariables(source, target, shape);
    return finish(instance, ["environment"], stored);
  }
  if (field.startsWith("environment:")) {
    const { instance, stored } = copyDedicatedVariable(
      source,
      target,
      field.slice("environment:".length),
    );
    return finish(instance, ["environment"], stored);
  }
  const key = field.slice("config:".length);
  const value = readConfig(source)[key];
  if (isStoredConfigValue(shape, key, value)) {
    return finish(target, [], [{ kind: "config", name: key }]);
  }
  // A stored secret on the target stays when the source has nothing to give it. The server writes
  // "" into cleared secret fields, so empty counts as nothing.
  return finish(
    (value === undefined || value === "") &&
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

/**
 * Whether pressing the action on `target` would change it, or report a secret it lacks. Redacted
 * values cannot be compared, so when `keyCopy` is on a stored secret of the source always counts:
 * the server answers `exists` for a target that holds one and the user decides whether to replace.
 */
export function providerInstanceFieldDiffers(
  source: ProviderInstanceConfig,
  target: ProviderInstanceConfig,
  field: ProviderInstanceFieldId,
  shape: ProviderInstanceCopyShape,
  keyCopy: boolean,
): boolean {
  const plan = planProviderInstanceCopy(source, target, field, shape);
  return (
    plan.changed ||
    plan.storedSecrets.some((secret) => keyCopy || !hasStoredSecret(target, secret, shape))
  );
}

/**
 * Whether a field of `source` would change any target, answered once per field however often it is
 * asked. Build it once per source instance and target list, not per row.
 */
export function createProviderInstanceCopyDiff(
  source: ProviderInstanceConfig,
  across:
    | {
        readonly targets: ReadonlyArray<Pick<ProviderInstanceCopyTarget, "instance">>;
        readonly shape: ProviderInstanceCopyShape;
        /** Whether this machine can send saved keys to the others. */
        readonly keyCopy: boolean;
      }
    | undefined,
): (field: ProviderInstanceFieldId) => boolean {
  const answers = new Map<ProviderInstanceFieldId, boolean>();
  return (field) => {
    if (across === undefined) return false;
    const known = answers.get(field);
    if (known !== undefined) return known;
    const differs = across.targets.some((target) =>
      providerInstanceFieldDiffers(source, target.instance, field, across.shape, across.keyCopy),
    );
    answers.set(field, differs);
    return differs;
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
    readonly environmentId: EnvironmentId;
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
