import {
  canonicalizeJson,
  DEFAULT_SERVER_SETTINGS,
  type EverywhereEntry,
  type EverywhereSettings,
  fitEverywhereSettings,
  isSharedDeviceSettingTimeAllowed,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  type ProjectId,
  type ProjectSettingsOverrides,
  type RepositoryIdentity,
  repositoryGroupingKeyOf,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { normalizeProjectPathForComparison } from "./path.ts";
import { resolveWorktreeCleanup } from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

type Json = Schema.Json;

/** Sparse lists with their own per-name rules; one may hold a program to run. */
const PROJECT_KEYS_APART = ["mcpServers", "disabledSkills"] as const;

const PROJECT_SETTINGS: ReadonlySet<string> = new Set(
  PROJECT_SCOPED_SERVER_SETTING_KEYS.filter(
    (key) => !(PROJECT_KEYS_APART as readonly string[]).includes(key),
  ),
);

/**
 * Server settings that apply everywhere. Left out on purpose: sign-ins and secrets, network
 * access, folders, a machine's name and icon, and lists with their own rules (accounts, models,
 * MCP servers, skills). The profile comes before the two intervals, because setting it resets them.
 */
const SERVER_SETTINGS: ReadonlySet<string> = new Set([
  ...PROJECT_SETTINGS,
  "fallbackModelSelection",
  "laterMessageHoldMinutes",
  "promptSuggestionsEnabled",
  "snoozePresets",
  "snoozeLimitedThreads",
  "autoResumeLimitedThreads",
  "batchQueuedAgentMessages",
  "backgroundActivityProfile",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "keepAwakeWhileAgentsWork",
  "mcpGatewayEnabled",
  "enableDeviceSupport",
  "simlockDeviceHostsEnabled",
  "workflowsEnabled",
  "workflowSkippedRunsKept",
  "ghqCloneLayout",
  "fastWorktreeCheckout",
  "reviewGuidesEnabled",
  "storageCleanup.browserArtifactsAfterDays",
  "storageCleanup.logsAfterDays",
  "speechPostProcessingModelSelection",
  "threadGroupsEnabled",
  "backgroundCompactionEnabled",
  "agentFeedback",
  "enableProviderUpdateChecks",
  "autoUpdateProviders",
]);

export type EverywhereScope =
  | { readonly kind: "everywhere" }
  | { readonly kind: "machine"; readonly id: string }
  | { readonly kind: "project"; readonly key: string };

export const EVERYWHERE: EverywhereScope = { kind: "everywhere" };

export const everywhereKey = (setting: string, scope: EverywhereScope): string =>
  scope.kind === "everywhere"
    ? setting
    : `${setting}@${scope.kind}:${scope.kind === "machine" ? scope.id : scope.key}`;

export function parseEverywhereKey(key: string): {
  readonly setting: string;
  readonly scope: EverywhereScope;
} {
  const at = key.indexOf("@");
  if (at === -1) return { setting: key, scope: EVERYWHERE };
  const setting = key.slice(0, at);
  const scope = key.slice(at + 1);
  return scope.startsWith("machine:")
    ? { setting, scope: { kind: "machine", id: scope.slice("machine:".length) } }
    : { setting, scope: { kind: "project", key: scope.slice("project:".length) } };
}

export const isClientSetting = (setting: string) => setting.startsWith("client.");
export const canDifferPerProject = (setting: string) => PROJECT_SETTINGS.has(setting);

/**
 * One key for a project on every machine: its repository, and the folder inside it. A project
 * without a repository exists on one machine only.
 */
export function everywhereProjectKey(project: {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}): string {
  const identity = project.repositoryIdentity;
  if (identity == null) return `folder/${project.projectId}`;
  const repository = repositoryGroupingKeyOf(identity);
  const root = normalizeProjectPathForComparison(identity.rootPath ?? "").replaceAll("\\", "/");
  const folder = normalizeProjectPathForComparison(project.workspaceRoot).replaceAll("\\", "/");
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return root !== "" && folder.startsWith(prefix) && folder.length > prefix.length
    ? `${repository}//${folder.slice(prefix.length)}`
    : repository;
}

const same = (left: Json | undefined, right: Json | undefined) =>
  left === undefined || right === undefined
    ? left === right
    : canonicalizeJson(left) === canonicalizeJson(right);

/** Two machines never disagree on the winner: an equal time falls back to comparing the text. */
const isNewer = (candidate: EverywhereEntry, current: EverywhereEntry | undefined) =>
  current === undefined ||
  candidate.setAt > current.setAt ||
  (candidate.setAt === current.setAt && canonicalizeJson(candidate) > canonicalizeJson(current));

/** The entries of `from` that `than` lacks or has older. */
export function newerEntries(from: EverywhereSettings, than: EverywhereSettings) {
  return Object.fromEntries(
    Object.entries(from).filter(([key, entry]) => isNewer(entry, than[key])),
  ) as EverywhereSettings;
}

/** `current` itself when `incoming` brings nothing new. A time over a day ahead waits. */
export function mergeEverywhere(
  current: EverywhereSettings,
  incoming: EverywhereSettings,
  now: number,
): EverywhereSettings {
  const newer = Object.entries(newerEntries(incoming, current)).filter(([, entry]) =>
    isSharedDeviceSettingTimeAllowed(entry.setAt, now),
  );
  return newer.length === 0
    ? current
    : fitEverywhereSettings({ ...current, ...Object.fromEntries(newer) });
}

/** One change on this copy, dated after everything it replaces even when this clock is behind. */
export function setEverywhereEntry(
  entries: EverywhereSettings,
  setting: string,
  scope: EverywhereScope,
  value: Json | undefined,
  options: {
    readonly now: number;
    /** What "everywhere" meant before; kept from the first time it is set. */
    readonly base?: Json | undefined;
  },
): EverywhereSettings {
  const key = everywhereKey(setting, scope);
  const known = [entries[setting], entries[key]].flatMap((entry) =>
    entry !== undefined && isSharedDeviceSettingTimeAllowed(entry.setAt, options.now)
      ? [Date.parse(entry.setAt) + 1]
      : [],
  );
  const base = scope.kind === "everywhere" ? (entries[setting]?.base ?? options.base) : undefined;
  return {
    ...entries,
    [key]: {
      ...(value === undefined ? {} : { value }),
      setAt: DateTime.formatIso(DateTime.makeUnsafe(Math.max(options.now, ...known))),
      ...(base === undefined ? {} : { base }),
    },
  };
}

/** What applies on a machine, before projects. Undefined while nobody has set it anywhere. */
export const valueOnMachine = (
  entries: EverywhereSettings,
  setting: string,
  machineId: string | null,
): Json | undefined => {
  const own =
    machineId === null
      ? undefined
      : entries[everywhereKey(setting, { kind: "machine", id: machineId })]?.value;
  // Null is a value, such as no fallback model.
  return own === undefined ? entries[setting]?.value : own;
};

/**
 * Keeps a machine's own value the first time it meets a setting others already set everywhere,
 * unless it had what everybody had. The difference is as old as the value it answers, so a choice
 * someone made for this machine since then wins.
 */
export function keepOwnValues(input: {
  readonly known: EverywhereSettings;
  readonly entries: EverywhereSettings;
  readonly machineId: string;
  readonly read: (setting: string) => Json | undefined;
  /** For an installation that never knew a time without `everywhere`. */
  readonly defaultOf?: ((setting: string) => Json | undefined) | undefined;
}): EverywhereSettings {
  const kept: Record<string, EverywhereEntry> = {};
  for (const [setting, entry] of Object.entries(input.entries)) {
    if (entry.value === undefined || setting.includes("@")) continue;
    if (input.known[setting] !== undefined) continue;
    const key = everywhereKey(setting, { kind: "machine", id: input.machineId });
    if (input.entries[key] !== undefined) continue;
    const own = input.read(setting);
    if (
      own === undefined ||
      same(own, entry.value) ||
      same(own, entry.base) ||
      (input.defaultOf !== undefined && same(own, input.defaultOf(setting)))
    ) {
      continue;
    }
    kept[key] = { value: own, setAt: entry.setAt };
  }
  return Object.keys(kept).length === 0 ? input.entries : { ...input.entries, ...kept };
}

const encodeSettings = Schema.encodeSync(Schema.toCodecJson(ServerSettings)) as (
  settings: ServerSettings,
) => { readonly [key: string]: Json | undefined };
const encodeOverrides = (settings: ServerSettings) =>
  (encodeSettings(settings).projectSettingsOverrides ?? {}) as Readonly<Record<string, Json>>;
const decodePatch = Schema.decodeUnknownOption(Schema.toCodecJson(ServerSettingsPatch));

const field = (tree: unknown, path: string): Json | undefined =>
  path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === "object"
          ? (value as Record<string, unknown>)[key]
          : undefined,
      tree,
    ) as Json | undefined;

/** Reads settings in the JSON form entries hold. */
function settingReader(settings: ServerSettings) {
  const encoded = encodeSettings(settings);
  return (setting: string): Json | undefined =>
    // Unset, the machine follows its older worktree rules; two machines compare by those.
    setting === "worktreeCleanup" && settings.worktreeCleanup === null
      ? ({ mode: "custom", rules: { ...resolveWorktreeCleanup(settings, null) } } as Json)
      : // The encoder leaves out `defaultThreadEnvMode` while it is null.
        (field(encoded, setting) ?? null);
}

const readDefault = settingReader(DEFAULT_SERVER_SETTINGS);

/** A server setting's JSON form, for comparing machines. */
export const readServerSetting = (settings: ServerSettings, setting: string): Json | undefined =>
  SERVER_SETTINGS.has(setting) ? settingReader(settings)(setting) : undefined;

/** The ordinary patch for one setting, as a server without `everywhere` takes it. */
export function serverSettingPatch(setting: string, value: Json): ServerSettingsPatch | null {
  if (!SERVER_SETTINGS.has(setting)) return null;
  const patch = setting.split(".").reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
  return Option.getOrNull(decodePatch(patch));
}

function projectOverridePatch(setting: string, value: Json): ProjectSettingsOverrides | null {
  const id = "project" as ProjectId;
  const patch = decodePatch({ projectSettingsOverrides: { [id]: { [setting]: value } } });
  return Option.getOrNull(patch)?.projectSettingsOverrides?.[id] ?? null;
}

/** Settings this version does not know are not kept: nobody checked who may write them. */
const isKnownEntry = (key: string) => {
  const { setting, scope } = parseEverywhereKey(key);
  if (scope.kind === "project") return PROJECT_SETTINGS.has(setting);
  return isClientSetting(setting) || SERVER_SETTINGS.has(setting);
};

export interface EverywhereHost {
  /** Null until the server has its id; then nothing machine-specific is kept or read. */
  readonly machineId: string | null;
  readonly projects: ReadonlyMap<ProjectId, string>;
  readonly now: number;
  /** False where an administrator's policy decides; the entry is kept but not used here. */
  readonly accepts?: ((setting: string) => boolean) | undefined;
}

/**
 * Settles one write to a server's settings. `after` is `before` with the ordinary part of the
 * patch. A change there to a setting that has an everywhere value, such as from the phone app,
 * becomes this machine's (or project's) difference. Then `incoming` is merged, the newest winning,
 * and every setting takes the value its entries give it here.
 */
export function settleEverywhere(
  before: ServerSettings,
  after: ServerSettings,
  incoming: EverywhereSettings | undefined,
  host: EverywhereHost,
): ServerSettings {
  const known = before.everywhere;
  if (incoming === undefined && Object.keys(known).length === 0) return after;
  let entries = recordOwnChanges(before, after, host);
  if (incoming !== undefined) {
    const readable = Object.entries(incoming).filter(([key]) => isKnownEntry(key));
    entries = mergeEverywhere(entries, Object.fromEntries(readable), host.now);
  }
  if (host.machineId !== null && entries !== known) {
    entries = keepOwnValues({
      known,
      entries,
      machineId: host.machineId,
      read: settingReader(after),
      defaultOf: after.joinedEverywhereNew ? readDefault : undefined,
    });
  }
  const settled = applyProjectValues(applyMachineValues(after, entries, host), entries, host);
  return settled.everywhere === entries ? settled : { ...settled, everywhere: entries };
}

function recordOwnChanges(
  before: ServerSettings,
  after: ServerSettings,
  host: EverywhereHost,
): EverywhereSettings {
  let entries = before.everywhere;
  if (before === after) return entries;
  const { machineId, now } = host;
  if (machineId !== null) {
    const was = settingReader(before);
    const is = settingReader(after);
    for (const setting of SERVER_SETTINGS) {
      const everywhere = valueOnMachine(entries, setting, null);
      if (valueOnMachine(entries, setting, machineId) === undefined) continue;
      const value = is(setting);
      if (value === undefined || same(was(setting), value)) continue;
      entries = setEverywhereEntry(
        entries,
        setting,
        { kind: "machine", id: machineId },
        same(value, everywhere) ? undefined : value,
        { now },
      );
    }
  }
  if (before.projectSettingsOverrides === after.projectSettingsOverrides) return entries;
  const was = encodeOverrides(before);
  const is = encodeOverrides(after);
  for (const [projectId, key] of host.projects) {
    for (const setting of PROJECT_SETTINGS) {
      const scope: EverywhereScope = { kind: "project", key };
      if (entries[everywhereKey(setting, scope)] === undefined) continue;
      const value = field(is[projectId], setting);
      if (same(field(was[projectId], setting), value)) continue;
      entries = setEverywhereEntry(entries, setting, scope, value, { now });
    }
  }
  return entries;
}

function applyMachineValues(
  settings: ServerSettings,
  entries: EverywhereSettings,
  host: EverywhereHost,
): ServerSettings {
  let current = settings;
  let read = settingReader(current);
  for (const setting of SERVER_SETTINGS) {
    const value = valueOnMachine(entries, setting, host.machineId);
    if (value === undefined || same(value, read(setting))) continue;
    if (host.accepts?.(setting) === false) continue;
    const patch = serverSettingPatch(setting, value);
    if (patch === null) continue;
    current = applyServerSettingsPatch(current, patch);
    read = settingReader(current);
  }
  return current;
}

function applyProjectValues(
  settings: ServerSettings,
  entries: EverywhereSettings,
  host: EverywhereHost,
): ServerSettings {
  const changed: Record<ProjectId, ProjectSettingsOverrides> = {};
  let encoded: Readonly<Record<string, Json>> | undefined;
  for (const [projectId, key] of host.projects) {
    for (const setting of PROJECT_SETTINGS) {
      const entry = entries[everywhereKey(setting, { kind: "project", key })];
      if (entry === undefined || host.accepts?.(setting) === false) continue;
      encoded ??= encodeOverrides(settings);
      if (same(field(encoded[projectId], setting), entry.value)) continue;
      const own: Record<string, unknown> = {
        ...(changed[projectId] ?? settings.projectSettingsOverrides[projectId]),
      };
      if (entry.value === undefined) delete own[setting];
      else {
        const override = projectOverridePatch(setting, entry.value);
        if (override === null) continue;
        Object.assign(own, override);
      }
      changed[projectId] = own;
    }
  }
  return Object.keys(changed).length === 0
    ? settings
    : applyServerSettingsPatch(settings, { projectSettingsOverrides: changed });
}

/** An edit made to the settings file by hand is this machine's own value, like any other change. */
export function keepFileEdits(settings: ServerSettings, host: EverywhereHost): ServerSettings {
  const { machineId, now } = host;
  if (machineId === null || Object.keys(settings.everywhere).length === 0) return settings;
  // What the file should hold, had nobody touched it.
  const expected = applyMachineValues(settings, settings.everywhere, host);
  if (expected === settings) return settings;
  const is = settingReader(settings);
  const should = settingReader(expected);
  let entries = settings.everywhere;
  for (const setting of SERVER_SETTINGS) {
    const value = is(setting);
    if (value === undefined || same(value, should(setting))) continue;
    if (valueOnMachine(entries, setting, machineId) === undefined) continue;
    const difference = same(value, valueOnMachine(entries, setting, null)) ? undefined : value;
    entries = setEverywhereEntry(entries, setting, { kind: "machine", id: machineId }, difference, {
      now,
    });
  }
  return entries === settings.everywhere ? settings : { ...settings, everywhere: entries };
}
