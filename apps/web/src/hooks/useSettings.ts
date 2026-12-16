import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useRef, useSyncExternalStore, use } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  AuthSettingsWriteScope,
  requiredScopesForServerSettingsPatch,
  type EnvironmentId,
  type ProviderInstanceMutation,
  type ProviderInstanceId,
  ServerSettings,
  SharedDeviceSettings,
  isSharedDeviceSettingTimeAllowed,
  type ServerSettingsPatch,
  sessionGrantsScope,
} from "@t3tools/contracts";
import {
  ClientSettingsFields,
  type ClientSettingsPatch,
  type ClientSettings,
  DEFAULT_CLIENT_SETTINGS,
  type EnvironmentIdentificationMode,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  filterModelPreferencesPatch,
  filterSharedServerPatch,
  mergeModelOrder,
  splitSharedServerPatch,
  supportsSharedSettingsSync,
} from "@t3tools/client-runtime/state/shared-settings";
import { ensureLocalApi } from "~/localApi";
import { subscribeBrowserClientSettingsWrites } from "~/clientPersistenceStorage";
import {
  environmentThemeDefinitionsAtom,
  getThemeDefinition,
  getThemePreviewSidebarArtwork,
  resolveThemeHalf,
  subscribeToThemePreview,
  themeAllowsSidebarArtwork,
} from "~/themePalette";
import {
  modelPreferencesMigrationPatch,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import * as Cause from "effect/Cause";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { toastManager } from "~/components/ui/toast";
import { isHostedStaticApp } from "~/hostedPairing";
import { environmentCatalog } from "~/connection/catalog";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import {
  readEnvironment,
  readEnvironmentProviders,
  readEnvironments,
  useEnvironments,
  usePrimaryEnvironment,
} from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  applySharedTheme,
  getThemeSnapshot,
  isSharedTheme,
  readSharedTheme,
  setAppearanceMode,
  useTheme,
} from "./useTheme";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import {
  environmentSession,
  environmentSessionStatesAtom,
  readEnvironmentScope,
  useEnvironmentScope,
} from "~/state/session";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSummaries } from "~/state/presentation";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import {
  HIDDEN_NAVIGATION_ENTRIES_STORAGE_KEY,
  HiddenNavigationEntries,
} from "./useHiddenNavigationEntries";
import {
  getLocalStorageItem,
  readLocalStorageValue,
  writeLocalStorageValue,
} from "./useLocalStorage";

const CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE = "[CLIENT_SETTINGS]";

type UnifiedSettingsPatch = ServerSettingsPatch & ClientSettingsPatch;

const clientSettingsListeners = new Set<() => void>();
const clientSettingsHydrationListeners = new Set<() => void>();
type ClientSettingsHydrationStatus = "pending" | "ready" | "failed" | "retrying";
let clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
let clientSettingsHydrationStatus: ClientSettingsHydrationStatus = "pending";
let clientSettingsHydrationPromise: Promise<void> | null = null;
let clientSettingsHydrationGeneration = 0;
let clientSettingsPersistenceQueue: Promise<void> = Promise.resolve();
let deferredClientSettingsPatchCount = 0;
let unsubscribeOtherTabClientSettings: (() => void) | null = null;

function emitClientSettingsChange() {
  for (const listener of clientSettingsListeners) {
    listener();
  }
}

function emitClientSettingsHydrationChange() {
  for (const listener of clientSettingsHydrationListeners) {
    listener();
  }
}

function getClientSettingsSnapshot(): ClientSettings {
  return clientSettingsSnapshot;
}

function replaceClientSettingsSnapshot(settings: ClientSettings): void {
  clientSettingsSnapshot = settings;
  emitClientSettingsChange();
}

function setClientSettingsHydrationStatus(nextStatus: ClientSettingsHydrationStatus): void {
  if (clientSettingsHydrationStatus === nextStatus) {
    return;
  }
  clientSettingsHydrationStatus = nextStatus;
  emitClientSettingsHydrationChange();
}

export function subscribeClientSettings(listener: () => void): () => void {
  clientSettingsListeners.add(listener);
  void hydrateClientSettings().catch(() => undefined);
  return () => {
    clientSettingsListeners.delete(listener);
  };
}

export function getClientSettingsHydratedSnapshot(): boolean {
  return clientSettingsHydrationStatus === "ready";
}

function getClientSettingsHydrationStatusSnapshot(): ClientSettingsHydrationStatus {
  return clientSettingsHydrationStatus;
}

export function subscribeClientSettingsHydration(listener: () => void): () => void {
  clientSettingsHydrationListeners.add(listener);
  void hydrateClientSettings().catch(() => undefined);
  return () => {
    clientSettingsHydrationListeners.delete(listener);
  };
}

async function hydrateClientSettings(): Promise<void> {
  if (clientSettingsHydrationStatus === "ready") {
    return;
  }
  if (clientSettingsHydrationPromise) {
    return clientSettingsHydrationPromise;
  }

  const hydrationGeneration = clientSettingsHydrationGeneration;
  setClientSettingsHydrationStatus(
    clientSettingsHydrationStatus === "failed" || clientSettingsHydrationStatus === "retrying"
      ? "retrying"
      : "pending",
  );
  const nextHydration = (async () => {
    try {
      const persistedSettings = await ensureLocalApi().persistence.getClientSettings();
      if (hydrationGeneration !== clientSettingsHydrationGeneration) {
        return;
      }
      if (persistedSettings) {
        replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
      }
      unsubscribeOtherTabClientSettings ??= subscribeBrowserClientSettingsWrites(
        refreshClientSettingsFromOtherTab,
      );
      setClientSettingsHydrationStatus("ready");
    } catch (error) {
      if (hydrationGeneration === clientSettingsHydrationGeneration) {
        setClientSettingsHydrationStatus("failed");
      }
      console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} hydrate failed`, {
        operation: "hydrate",
        ...safeErrorLogAttributes(error),
      });
      throw error;
    }
  })();

  const hydrationPromise = nextHydration.finally(() => {
    if (clientSettingsHydrationPromise === hydrationPromise) {
      clientSettingsHydrationPromise = null;
    }
  });
  clientSettingsHydrationPromise = hydrationPromise;

  return clientSettingsHydrationPromise;
}

function refreshClientSettingsFromOtherTab(): void {
  void enqueueClientSettingsPersistence(async () => {
    const persistedSettings = await ensureLocalApi().persistence.getClientSettings();
    if (persistedSettings) {
      replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
    }
  }).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} refresh failed`, {
      operation: "refresh",
      ...safeErrorLogAttributes(error),
    });
  });
}

const defaultClientSettingsPersistence = (settings: ClientSettings): Promise<void> =>
  ensureLocalApi().persistence.setClientSettings(settings);

function enqueueClientSettingsPersistence<A>(work: () => Promise<A>): Promise<A> {
  const result = clientSettingsPersistenceQueue.then(work);
  clientSettingsPersistenceQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function snapshotKeys(keys: ReadonlyArray<string>): Record<string, unknown> {
  const current = getClientSettingsSnapshot() as Record<string, unknown>;
  return Object.fromEntries(keys.map((key) => [key, current[key]]));
}

// Settings shows the in-memory value, so a save that failed must not keep looking saved.
function revertFailedClientSettingsPatch(
  patch: Record<string, unknown>,
  previous: Record<string, unknown>,
): void {
  const current = getClientSettingsSnapshot() as Record<string, unknown>;
  // A key someone changed after this patch keeps its newer value.
  const reverted = Object.keys(previous).filter((key) => current[key] === patch[key]);
  if (reverted.length === 0) return;
  replaceClientSettingsSnapshot({
    ...getClientSettingsSnapshot(),
    ...Object.fromEntries(reverted.map((key) => [key, previous[key]])),
  });
}

export function persistClientSettingsPatch(
  patch: ClientSettingsPatch,
  persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
): Promise<void> {
  // Patches queued before hydration must publish before newer optimistic patches.
  const deferPatch =
    clientSettingsHydrationStatus !== "ready" || deferredClientSettingsPatchCount > 0;
  const patchKeys = Object.keys(patch);
  // A deferred patch is not applied yet, so its previous values are read when its turn comes.
  let previous = deferPatch ? null : snapshotKeys(patchKeys);
  if (deferPatch) {
    deferredClientSettingsPatchCount += 1;
  } else {
    replaceClientSettingsSnapshot({ ...getClientSettingsSnapshot(), ...patch });
  }
  return enqueueClientSettingsPersistence(async () => {
    if (deferPatch) {
      try {
        if (clientSettingsHydrationStatus !== "ready") {
          await hydrateClientSettings();
        }
      } finally {
        deferredClientSettingsPatchCount -= 1;
      }
    }
    previous ??= snapshotKeys(patchKeys);
    // Also reapplies an optimistic patch that a refresh from another tab replaced.
    const current = getClientSettingsSnapshot();
    if (
      !Object.entries(patch).every(([key, value]) => current[key as keyof ClientSettings] === value)
    ) {
      replaceClientSettingsSnapshot({ ...current, ...patch });
    }
    await persist(getClientSettingsSnapshot());
  }).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} persist failed`, {
      operation: "persist",
      ...safeErrorLogAttributes(error),
    });
    if (previous) revertFailedClientSettingsPatch(patch, previous);
    toastManager.add({
      type: "warning",
      title: m(msg("Setting not saved")),
      description: m(
        msg`Could not save on this device: ${{
          error:
            (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
            m(msg("The save failed. Try again.")),
        }}`,
      ),
    });
  });
}

/** Reapply to newer snapshots after pending writes to avoid losing concurrent changes. */
export async function persistClientSettingsUpdate(
  update: (current: ClientSettings) => ClientSettings,
  persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
): Promise<ClientSettings> {
  return enqueueClientSettingsPersistence(async () => {
    if (clientSettingsHydrationStatus !== "ready") {
      await hydrateClientSettings();
    }
    for (;;) {
      const current = getClientSettingsSnapshot();
      const next = update(current);
      await persist(next);
      if (getClientSettingsSnapshot() === current) {
        replaceClientSettingsSnapshot(next);
        return next;
      }
    }
  });
}

const SERVER_SETTINGS_KEYS = new Set<string>(Struct.keys(ServerSettings.fields));

function splitPatch(patch: UnifiedSettingsPatch): {
  serverPatch: ServerSettingsPatch;
  clientPatch: ClientSettingsPatch;
} {
  const serverPatch: Record<string, unknown> = {};
  const clientPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (SERVER_SETTINGS_KEYS.has(key)) {
      serverPatch[key] = value;
    } else {
      clientPatch[key] = value;
    }
  }
  return {
    serverPatch: serverPatch as ServerSettingsPatch,
    clientPatch: clientPatch as ClientSettingsPatch,
  };
}

export function getClientSettings(): ClientSettings {
  return getClientSettingsSnapshot();
}

export function isClientSettingsHydrated(): boolean {
  return getClientSettingsHydratedSnapshot();
}

/** Failed reads reject and remain retryable so defaults cannot overwrite saved preferences. */
export function ensureClientSettingsHydrated(): Promise<void> {
  return hydrateClientSettings();
}

export function useClientSettingsHydrated(): boolean {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydratedSnapshot,
    () => false,
  );
}

export function useClientSettingsHydrationStatus(): ClientSettingsHydrationStatus {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydrationStatusSnapshot,
    () => "pending",
  );
}

const getDefaultClientSettings = () => DEFAULT_CLIENT_SETTINGS;
const selectWholeClientSettings = (settings: ClientSettings) => settings;

/** Structurally equal selections retain their reference and skip rendering. */
export function useClientSettings<T = ClientSettings>(
  selector?: (settings: ClientSettings) => T,
): T {
  return useSyncExternalStoreWithSelector(
    subscribeClientSettings,
    getClientSettingsSnapshot,
    getDefaultClientSettings,
    selector ?? (selectWholeClientSettings as (settings: ClientSettings) => T),
    Equal.equals,
  );
}

export function useLayoutMode() {
  return useClientSettings((settings) => settings.layoutMode);
}

export function mergeEnvironmentSettings(
  serverSettings: ServerSettings,
  clientSettings: ClientSettings,
): UnifiedSettings {
  // Older untyped adapters can return retired client keys; server values must win.
  return {
    ...clientSettings,
    ...serverSettings,
    ...resolveModelPreferences(serverSettings, clientSettings),
  };
}

const selectLegacyModelPreferences = (settings: ClientSettings) => ({
  favorites: settings.favorites,
  providerModelPreferences: settings.providerModelPreferences,
});

// Servers that predate `migrateModelPreferences` drop it and keep reporting null favorites.
const attemptedMigrationGenerations = new Map<EnvironmentId, number>();

const modelPreferencesMigrationTargetsAtom = Atom.make((get) =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
    const generation = Option.match(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      {
        onNone: () => null,
        onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
      },
    );
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return generation === null || settings === null
      ? []
      : [{ environmentId, generation, settings }];
  }),
).pipe(Atom.withLabel("web-model-preferences-migration-targets"));

function migrateModelPreferences(): void {
  if (clientSettingsHydrationStatus !== "ready") return;
  for (const { environmentId, generation, settings } of appAtomRegistry.get(
    modelPreferencesMigrationTargetsAtom,
  )) {
    if (attemptedMigrationGenerations.get(environmentId) === generation) continue;
    const patch = modelPreferencesMigrationPatch(settings, clientSettingsSnapshot);
    if (!patch) continue;
    attemptedMigrationGenerations.set(environmentId, generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch } },
      { reportFailure: false },
    );
  }
}

/** Moves this client's legacy model preferences onto each server, once per connection. */
export function startModelPreferencesMigration(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(modelPreferencesMigrationTargetsAtom, migrateModelPreferences),
    subscribeClientSettings(migrateModelPreferences),
    subscribeClientSettingsHydration(migrateModelPreferences),
  ];
  migrateModelPreferences();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

export function useMergedSettings<T = UnifiedSettings>(
  serverSettings: ServerSettings,
  selector?: (settings: UnifiedSettings) => T,
): T {
  return useClientSettings((clientSettings) => {
    const merged = mergeEnvironmentSettings(serverSettings, clientSettings);
    return selector ? selector(merged) : (merged as T);
  });
}

function resolveEnvironmentIdentificationMode(input: {
  mode: EnvironmentIdentificationMode;
  settingsHydrated: boolean;
  paletteThemeActive?: boolean;
  paletteThemeAllowsArtwork?: boolean;
}): EnvironmentIdentificationMode {
  if (!input.settingsHydrated) return "none";
  const isArtwork = input.mode !== "pill" && input.mode !== "none";
  return input.paletteThemeActive && !input.paletteThemeAllowsArtwork && isArtwork
    ? "pill"
    : input.mode;
}

export function useEnvironmentIdentificationMode(): EnvironmentIdentificationMode {
  const settingsHydrated = useClientSettingsHydrated();
  const mode = useClientSettings((settings) => settings.environmentIdentificationMode);
  const { resolvedTheme, theme, themeHalves } = useTheme();
  const previewSidebarArtwork = useSyncExternalStore(
    subscribeToThemePreview,
    getThemePreviewSidebarArtwork,
    () => null,
  );
  const activeTheme = resolveThemeHalf(theme, themeHalves, resolvedTheme);
  const activeThemeDefinition = getThemeDefinition(activeTheme);
  return resolveEnvironmentIdentificationMode({
    mode,
    settingsHydrated,
    paletteThemeActive: previewSidebarArtwork !== null || activeThemeDefinition !== null,
    paletteThemeAllowsArtwork: previewSidebarArtwork ?? themeAllowsSidebarArtwork(activeTheme),
  });
}

export async function prepareModelPreferencesPatch(
  settings: ServerSettings,
  patch: ServerSettingsPatch,
): Promise<ServerSettingsPatch> {
  if (settings.favorites === null || settings.providerModelPreferences === null) {
    await ensureClientSettingsHydrated();
  }
  return { ...modelPreferencesMigrationPatch(settings, getClientSettings()), ...patch };
}

export function modelPreferencesFailure(
  label: string,
  result: AtomCommandResult<unknown, unknown>,
): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return m(
    msg`Could not save on ${{ label }}: ${{
      error:
        (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
        m(msg("The save failed. Try reconnecting and saving again.")),
    }}`,
  );
}

/**
 * Saves the desired model preference changes on every other connected environment that has the
 * same provider instance, and returns why the ones that could not take them did not.
 */
async function saveModelPreferencesElsewhere(
  sourceId: EnvironmentId,
  patch: ServerSettingsPatch,
  persist: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  }) => Promise<AtomCommandResult<ServerSettings, unknown>>,
): Promise<string[]> {
  const sourceDrivers = new Map(
    (readEnvironmentProviders(sourceId) ?? []).map((provider) => [
      provider.instanceId,
      provider.driver,
    ]),
  );
  const denied: string[] = [];
  const writes = readEnvironments().flatMap((environment) => {
    const settings = environment.serverConfig?.settings;
    if (environment.environmentId === sourceId || !settings) return [];
    if (!supportsSharedSettingsSync(environment)) return [];
    const providers = readEnvironmentProviders(environment.environmentId) ?? [];
    const targetPatch = filterModelPreferencesPatch(patch, (instanceId) =>
      providers.some(
        (provider) =>
          provider.instanceId === instanceId && provider.driver === sourceDrivers.get(instanceId),
      ),
    );
    if (Object.keys(targetPatch).length === 0) return [];
    if (!readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)) {
      denied.push(environment.label);
      return [];
    }
    return [{ environment, settings, targetPatch }];
  });
  const failures = await Promise.all(
    writes.map(async ({ environment, settings, targetPatch }) => {
      const result = await prepareModelPreferencesPatch(settings, targetPatch).then(
        (prepared) => {
          const order = prepared.setProviderModelOrder;
          const current = order
            ? resolveModelPreferences(settings, getClientSettings()).providerModelPreferences[
                order.provider
              ]?.modelOrder
            : undefined;
          return persist({
            environmentId: environment.environmentId,
            input: {
              patch:
                order && current
                  ? {
                      ...prepared,
                      setProviderModelOrder: {
                        ...order,
                        modelOrder: mergeModelOrder(current, order.modelOrder),
                      },
                    }
                  : prepared,
            },
          });
        },
        (error: unknown) => AsyncResult.failure(Cause.die(error)),
      );
      return modelPreferencesFailure(environment.label, result) ?? [];
    }),
  ).then((lines) => lines.flat());
  if (denied.length > 0) {
    failures.push(
      m(
        msg`This connection lacks permission to change settings on ${{ environments: denied.join(", ") }}.`,
      ),
    );
  }
  return failures;
}

/** `acrossMachines` also applies each change on other connected environments with that provider. */
export function useUpdateEnvironmentModelPreferences(
  environmentId: EnvironmentId | null,
  options?: { readonly acrossMachines?: boolean },
) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  const save = useAtomCommand(serverEnvironment.updateSettings, "model preferences update");
  const saveElsewhere = useAtomCommand(serverEnvironment.updateSettings, {
    label: "model preferences update",
    reportFailure: false,
  });
  const acrossMachines = options?.acrossMachines === true;
  return async (patch: ServerSettingsPatch, call?: { readonly localOnly?: boolean }) => {
    if (!environmentId || !settings) return;
    let prepared: ServerSettingsPatch;
    try {
      prepared = await prepareModelPreferencesPatch(settings, patch);
    } catch {
      toastManager.add({
        type: "error",
        title: m(msg("Model preferences not saved")),
        description: m(msg("Could not load saved model preferences. Try again.")),
      });
      return;
    }
    if (!acrossMachines || call?.localOnly) {
      return save({ environmentId, input: { patch: prepared } });
    }
    const saved = save({ environmentId, input: { patch: prepared } });
    void Promise.all([
      saved,
      saveModelPreferencesElsewhere(environmentId, patch, saveElsewhere),
    ]).then(([result, failures]) => {
      const here = modelPreferencesFailure(
        readEnvironment(environmentId)?.label ?? environmentId,
        result,
      );
      const lines = here === null ? failures : [here, ...failures];
      if (lines.length === 0) return;
      toastManager.add({
        type: "error",
        title: m(msg("Model preferences not saved")),
        description: lines.join("\n"),
      });
    });
    return saved;
  };
}

/** Send the desired state so two clients adding a favorite do not cancel each other. */
export function useToggleEnvironmentModelFavorite(
  environmentId: EnvironmentId | null,
  options?: { readonly acrossMachines?: boolean },
) {
  const registry = use(RegistryContext);
  const pendingFavorites = useRef(
    new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>(),
  );
  const save = useUpdateEnvironmentModelPreferences(environmentId, options);
  return async (provider: ProviderInstanceId, model: string) => {
    if (!environmentId) return;
    const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
    const settings = registry.get(settingsAtom);
    if (!settings) return;
    if (settings.favorites === null) {
      try {
        await ensureClientSettingsHydrated();
      } catch {
        toastManager.add({
          type: "error",
          title: m(msg("Favorites not saved")),
          description: m(msg("Could not load saved model preferences. Try again.")),
        });
        return;
      }
    }
    const currentSettings = registry.get(settingsAtom) ?? settings;
    const favorites = resolveModelPreferences(currentSettings, getClientSettings()).favorites;
    const key = JSON.stringify([environmentId, provider, model]);
    const previous = pendingFavorites.current.get(key);
    // Keep the acknowledged choice until the config stream catches up with the RPC reply.
    const previousFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? previous.favorite
        : favorites.some((favorite) => favorite.provider === provider && favorite.model === model);
    const pending = {
      favorite: !previousFavorite,
      settings: currentSettings,
      pending: true,
    };
    pendingFavorites.current.set(key, pending);
    const result = await save({
      setModelFavorites: [{ provider, model, favorite: pending.favorite }],
    });
    if (
      result &&
      AsyncResult.isSuccess(result) &&
      registry.get(settingsAtom)?.favorites === currentSettings.favorites
    ) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.current.get(key) === pending) {
      if (
        previous &&
        !previous.pending &&
        registry.get(settingsAtom)?.favorites === previous.settings.favorites
      ) {
        pendingFavorites.current.set(key, previous);
      } else {
        pendingFavorites.current.delete(key);
      }
    }
  };
}

const noEnvironmentSettingsAtom = Atom.make<ServerSettings | null>(null);

export function useEnvironmentModelPreferences(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  const legacy = useClientSettings(selectLegacyModelPreferences);
  return resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, legacy);
}

export function useEnvironmentSettings<T = UnifiedSettings>(
  environmentId: EnvironmentId,
  selector?: (settings: UnifiedSettings) => T,
): T {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return useMergedSettings(serverSettings ?? DEFAULT_SERVER_SETTINGS, selector);
}

export function usePersistEnvironmentProviderInstanceMutation(environmentId: EnvironmentId) {
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  return (providerInstanceMutation: ProviderInstanceMutation, patch: ServerSettingsPatch = {}) =>
    mutateProviderInstance({
      environmentId,
      input: { patch, providerInstanceMutation },
    });
}

export function usePrimarySettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  const settings = useAtomValue(primaryServerSettingsAtom);
  return useMergedSettings(settings, selector);
}

export const PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE = msg(
  "This setting is saved on a server, and the hosted app is not anchored to one. Change it from the desktop app or from the server's own address.",
);

/** Hosted clients have no primary: usePrimarySettings reads defaults and cannot write. */
export function usePrimarySettingsAvailable(): boolean {
  const primaryEnvironment = usePrimaryEnvironment();
  return primaryEnvironment !== null || !isHostedStaticApp();
}

function useSharedSettingsSyncTargetIds(includePending = false): ReadonlyArray<EnvironmentId> {
  const { environments } = useEnvironments();
  const targetIds = environments
    .filter(supportsSharedSettingsSync)
    .map(({ environmentId }) => environmentId);
  const results = useAtomValue(environmentSessionStatesAtom(environmentIdsKey(targetIds)));
  return targetIds.flatMap((environmentId, index) => {
    const result = results[index]!;
    // Let the server authorize shared edits with cold grants; suggestions still need confirmed grants.
    if (includePending && result._tag === "Initial") {
      return [environmentId];
    }
    const session = result._tag === "Failure" ? null : AsyncResult.getOrElse(result, () => null);
    return session !== null && sessionGrantsScope(session, AuthSettingsWriteScope)
      ? [environmentId]
      : [];
  });
}

function deniedSettingsDescription(environmentLabel: string | null | undefined): string {
  return environmentLabel == null
    ? m(msg("This connection lacks permission to change settings on the selected environment."))
    : m(
        msg`This connection lacks permission to change settings on ${{ environments: environmentLabel }}.`,
      );
}

function useUpdateSettingsTarget(environmentId: EnvironmentId | null) {
  useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, {
    label: "server settings update",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const persistServerSettings = async (
    request: Parameters<typeof persist>[0],
    onFailed?: () => void,
  ) => {
    const result = await persist(request);
    if (result._tag === "Failure") onFailed?.();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const label =
        environments.find((environment) => environment.environmentId === request.environmentId)
          ?.label ?? request.environmentId;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Setting not saved")),
        description: m(
          msg`Could not save on ${{ label }}: ${{
            error:
              (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
              m(msg("The save failed. Try reconnecting and saving again.")),
          }}`,
        ),
      });
    }
    return result;
  };
  const sharedSettingsSyncTargetIds = useSharedSettingsSyncTargetIds(true);
  const updateSettings = (
    patch: UnifiedSettingsPatch,
    options?: { readonly onFailed?: () => void; readonly onSaved?: () => void },
  ) => {
    const { serverPatch, clientPatch } = splitPatch(patch);

    const canWriteServerPatch =
      environmentId === null ||
      requiredScopesForServerSettingsPatch(serverPatch).every((scope) =>
        readEnvironmentScope(environmentId, scope),
      );
    if (Object.keys(serverPatch).length > 0 && !canWriteServerPatch) {
      options?.onFailed?.();
      toastManager.add({
        type: "warning",
        title: m(msg("Setting not saved")),
        description: deniedSettingsDescription(
          environments.find((target) => target.environmentId === environmentId)?.label,
        ),
      });
    }
    if (Object.keys(serverPatch).length > 0 && canWriteServerPatch) {
      const { sharedPatch, localPatch } = splitSharedServerPatch(serverPatch);
      // Dropping the write silently leaves the control looking saved.
      const warnUnsaved = (description = m(PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE)) => {
        options?.onFailed?.();
        return toastManager.add({
          type: "warning",
          title: m(msg("Setting not saved")),
          description,
        });
      };
      if (Object.keys(localPatch).length > 0) {
        if (environmentId) {
          void persistServerSettings(
            { environmentId, input: { patch: localPatch } },
            options?.onFailed,
          ).then((result) => {
            if (result._tag === "Success") options?.onSaved?.();
          });
        } else {
          warnUnsaved();
        }
      }
      if (Object.keys(sharedPatch).length > 0) {
        const sourceSettings = environments.find((target) => target.environmentId === environmentId)
          ?.serverConfig?.settings;
        const targets = new Set(sharedSettingsSyncTargetIds);
        if (environmentId) {
          targets.add(environmentId);
        }
        const writes: Array<Parameters<typeof persist>[0]> = [];
        const deniedLabels: string[] = [];
        for (const targetId of targets) {
          const target = environments.find((candidate) => candidate.environmentId === targetId);
          const targetPatch = filterSharedServerPatch(
            sharedPatch,
            target?.serverConfig?.settings,
            sourceSettings,
            targetId === environmentId,
          );
          if (Object.keys(targetPatch).length === 0) continue;
          const session = appAtomRegistry.get(environmentSession.sessionStateAtom(targetId));
          if (
            session._tag !== "Initial" &&
            !requiredScopesForServerSettingsPatch(sharedPatch).every((scope) =>
              readEnvironmentScope(targetId, scope),
            )
          ) {
            deniedLabels.push(target?.label ?? targetId);
            continue;
          }
          writes.push({
            environmentId: targetId,
            input: { patch: targetPatch },
          });
        }
        if (writes.length === 0) {
          warnUnsaved(
            deniedLabels.length > 0
              ? m(
                  msg`This connection lacks permission to change settings on ${{ environments: deniedLabels.join(", ") }}.`,
                )
              : targets.size > 0
                ? m(msg("Update older servers to save this setting."))
                : undefined,
          );
        } else {
          void Promise.all(
            writes.map(async (request) => ({
              label:
                environments.find((target) => target.environmentId === request.environmentId)
                  ?.label ?? request.environmentId,
              result: await persist(request),
            })),
          ).then((outcomes) => {
            if (
              deniedLabels.length > 0 ||
              outcomes.some(({ result }) => result._tag === "Failure")
            ) {
              options?.onFailed?.();
            }
            const failures = outcomes.flatMap(({ label, result }) => {
              if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return [];
              const error = squashAtomCommandFailure(result);
              return [
                m(
                  msg`Could not save on ${{ label }}: ${{
                    error:
                      (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
                      m(msg("The save failed. Try reconnecting and saving again.")),
                  }}`,
                ),
              ];
            });
            if (
              deniedLabels.length === 0 &&
              outcomes.every(({ result }) => result._tag === "Success")
            ) {
              options?.onSaved?.();
            }
            if (failures.length === 0) return;
            const saved = outcomes
              .filter(({ result }) => result._tag === "Success")
              .map(({ label }) => label);
            toastManager.add({
              type: "error",
              title:
                saved.length > 0
                  ? m(msg("Setting saved on some environments"))
                  : m(msg("Setting not saved")),
              description: [
                ...failures,
                ...(saved.length > 0
                  ? [m(msg`Saved on ${{ environments: saved.join(", ") }}.`)]
                  : []),
              ].join("\n"),
            });
          });
        }
      }
    }
    if (Object.keys(clientPatch).length > 0) {
      void persistClientSettingsPatch(clientPatch);
    }
  };

  return updateSettings;
}

export function useUpdateEnvironmentSettings(environmentId: EnvironmentId | null) {
  return useUpdateSettingsTarget(environmentId);
}

export function useUpdatePrimarySettings() {
  return useUpdateSettingsTarget(usePrimaryEnvironment()?.environmentId ?? null);
}

export function updateClientSettings(patch: ClientSettingsPatch): Promise<void> {
  return persistClientSettingsPatch(patch);
}

const shareableClientSettings = Struct.pick(ClientSettingsFields.fields, [
  "appearanceContrast",
  "chatWidth",
  "composerRichTextEnabled",
  "confirmQuit",
  "confirmTerminalClose",
  "confirmThreadArchive",
  "confirmThreadDelete",
  "confirmThreadUnpin",
  "effortDisplay",
  "environmentIdentificationMode",
  "followUpBehavior",
  "fontFamilyCode",
  "fontFamilyComposer",
  "fontFamilySans",
  "fontFamilyTerminal",
  "fontSizeCode",
  "fontSizeInterface",
  "fontSizePrompt",
  "fontSizeTerminal",
  "fontSmoothing",
  "glassOpacity",
  "htmlPreviewWidth",
  "inAppNotificationsEnabled",
  "layoutMode",
  "mathRenderingEnabled",
  "notificationMode",
  "onOpen",
  "panelAnimationDurationMs",
  "persistComposerContextStrip",
  "screenReaderAnnouncements",
  "screenReaderWindowTitle",
  "sendShortcut",
  "showSkillsInSlashMenu",
  "sidebarProjectGroupingMode",
  "sidebarProjectSortOrder",
  "sidebarRowLayout",
  "sidebarWorkingShelfEnabled",
  "sideThreadOpenTarget",
  "threadDetailsItems",
  "threadDetailsOrder",
  "threadDetailsUsageEnabled",
  "timestampFormat",
  "toolCallVisibility",
  "usageLimitsShowUsed",
  "wordWrap",
]);
const sharedClientValueChecks = new Map(
  Object.entries(shareableClientSettings).map(([key, schema]) => [key, Schema.is(schema)]),
);
const isSharedDeviceSettings = Schema.is(SharedDeviceSettings);

function sharedStorageSetting<T>(key: string, fallback: T, schema: Schema.Codec<T, T>) {
  const isValid = Schema.is(schema);
  return {
    isValid,
    read: () => readLocalStorageValue(key, fallback, schema),
    apply: (value: unknown) => {
      if (!isValid(value)) return false;
      writeLocalStorageValue(key, value, fallback, schema);
      return Equal.equals(getLocalStorageItem(key, schema), value);
    },
  };
}

const isAppearanceMode = Schema.is(Schema.Literals(["light", "dark", "system"]));
const shareableLocalSettings = {
  appearanceMode: {
    isValid: isAppearanceMode,
    read: () => getThemeSnapshot().appearanceMode,
    apply: (value: unknown) => isAppearanceMode(value) && setAppearanceMode(value),
  },
  hiddenNavigationEntries: sharedStorageSetting(
    HIDDEN_NAVIGATION_ENTRIES_STORAGE_KEY,
    [],
    HiddenNavigationEntries,
  ),
  theme: { isValid: isSharedTheme, read: readSharedTheme, apply: applySharedTheme },
  typographyAdvanced: sharedStorageSetting(TYPOGRAPHY_ADVANCED_STORAGE_KEY, false, Schema.Boolean),
};

type ShareableClientSetting = keyof typeof shareableClientSettings;
export type SharedDeviceSettingKey = ShareableClientSetting | keyof typeof shareableLocalSettings;
type SharedDeviceSettingEntry = SharedDeviceSettings[string];
const pendingDeviceSettingsSharesAtom = Atom.make<readonly SharedDeviceSettings[]>([]);

function isShareableClientSetting(key: string): key is ShareableClientSetting {
  return Object.hasOwn(shareableClientSettings, key);
}

function isShareableLocalSetting(key: string): key is keyof typeof shareableLocalSettings {
  return Object.hasOwn(shareableLocalSettings, key);
}

const appliedDeviceSettingStorageKey = (key: SharedDeviceSettingKey) =>
  `t3code:shared-device-setting-applied:v1:${key}`;
const appliedDeviceSettings = new Map<SharedDeviceSettingKey, string>();

function readAppliedDeviceSetting(key: SharedDeviceSettingKey) {
  const applied = appliedDeviceSettings.get(key) ?? "";
  try {
    const stored = window.localStorage.getItem(appliedDeviceSettingStorageKey(key)) ?? "";
    if (stored > applied && isSharedDeviceSettingTimeAllowed(stored, Date.now())) return stored;
  } catch {}
  return applied;
}

function readDeviceSettingReceipt(key: SharedDeviceSettingKey) {
  return appAtomRegistry.get(pendingDeviceSettingsSharesAtom).reduce((latest, publication) => {
    const setAt = publication[key]?.setAt ?? "";
    return setAt > latest ? setAt : latest;
  }, readAppliedDeviceSetting(key));
}

function recordAppliedDeviceSetting(key: SharedDeviceSettingKey, setAt: string) {
  if (setAt <= readAppliedDeviceSetting(key)) return;
  appliedDeviceSettings.set(key, setAt);
  try {
    window.localStorage.setItem(appliedDeviceSettingStorageKey(key), setAt);
  } catch {}
}

export function newestSharedDeviceSettings(
  publications: readonly SharedDeviceSettings[],
  readApplied: (key: SharedDeviceSettingKey) => string,
  invalid = new Set<string>(),
  now = Date.now(),
) {
  const newest = new Map<SharedDeviceSettingKey, SharedDeviceSettingEntry>();
  for (const publication of publications) {
    for (const [key, entry] of Object.entries(publication)) {
      if (!isShareableClientSetting(key) && !isShareableLocalSetting(key)) continue;
      if (!isSharedDeviceSettingTimeAllowed(entry.setAt, now)) continue;
      if (entry.setAt <= (newest.get(key)?.setAt ?? readApplied(key))) continue;
      const publicationKey = `${key}@${entry.setAt}`;
      if (invalid.has(publicationKey)) continue;
      const isValid = isShareableClientSetting(key)
        ? sharedClientValueChecks.get(key)
        : shareableLocalSettings[key].isValid;
      if (entry.value === null || isValid?.(entry.value)) {
        newest.set(key, entry);
      } else {
        if (invalid.size >= 256) invalid.delete(invalid.values().next().value!);
        invalid.add(publicationKey);
      }
    }
  }
  return newest;
}

const sharedDevicePublicationsAtom = Atom.make((get) => {
  const next = get(environmentSummaries.connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const entries = get(serverEnvironment.configValueAtom(environmentId))?.settings
      .sharedDeviceSettings;
    return entries === undefined || Object.keys(entries).length === 0 ? [] : [entries];
  });
  const previous = Option.getOrNull(get.self<readonly SharedDeviceSettings[]>());
  return previous !== null &&
    previous.length === next.length &&
    previous.every((entry, index) => entry === next[index])
    ? previous
    : next;
}).pipe(Atom.withLabel("web-shared-device-publications"));

export async function prepareDeviceSettingsShare(
  keys: readonly SharedDeviceSettingKey[],
  clear: boolean,
) {
  if (!clear && keys.some(isShareableClientSetting)) await ensureClientSettingsHydrated();
  const publications = appAtomRegistry.get(sharedDevicePublicationsAtom);
  const now = Date.now();
  const latest = Math.max(
    now,
    ...keys
      .flatMap((key) => [
        readDeviceSettingReceipt(key),
        ...publications.map((publication) => publication[key]?.setAt ?? ""),
      ])
      .filter((setAt) => isSharedDeviceSettingTimeAllowed(setAt, now))
      .map((setAt) => Date.parse(setAt) + 1),
  );
  const setAt = new Date(latest).toISOString();
  const sharedDeviceSettings = Object.fromEntries(
    keys.map((key) => [
      key,
      {
        value: clear
          ? null
          : isShareableClientSetting(key)
            ? getClientSettings()[key]
            : shareableLocalSettings[key].read(),
        setAt,
      },
    ]),
  );
  if (!isSharedDeviceSettings(sharedDeviceSettings)) {
    throw new Error(m(msg("Too large to share")));
  }
  // The publishing device already has the values, even if its config stream echoes them before the save returns.
  appAtomRegistry.update(pendingDeviceSettingsSharesAtom, (pending) => [
    ...pending,
    sharedDeviceSettings,
  ]);
  return {
    patch: { sharedDeviceSettings },
    settle: (published: boolean) => {
      try {
        if (published) {
          for (const key of keys) recordAppliedDeviceSetting(key, setAt);
        }
      } finally {
        appAtomRegistry.update(pendingDeviceSettingsSharesAtom, (pending) =>
          pending.filter((entry) => entry !== sharedDeviceSettings),
        );
      }
    },
  };
}

export function startSharedDeviceSettingsAdoption() {
  const invalid = new Set<string>();
  const reportFailure = (error: unknown) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} shared settings adoption failed`, {
      ...safeErrorLogAttributes(error),
    });
  };
  let pending = false;
  let running = false;
  const adopt = async () => {
    while (pending) {
      pending = false;
      const entries = newestSharedDeviceSettings(
        appAtomRegistry.get(sharedDevicePublicationsAtom),
        readDeviceSettingReceipt,
        invalid,
      );
      const clientEntries: Array<[SharedDeviceSettingKey, SharedDeviceSettingEntry]> = [];
      for (const [key, entry] of entries) {
        try {
          if (entry.setAt <= readDeviceSettingReceipt(key)) continue;
          if (entry.value === null) {
            recordAppliedDeviceSetting(key, entry.setAt);
          } else if (isShareableLocalSetting(key)) {
            if (shareableLocalSettings[key].apply(entry.value))
              recordAppliedDeviceSetting(key, entry.setAt);
          } else {
            clientEntries.push([key, entry]);
          }
        } catch (error) {
          reportFailure(error);
        }
      }
      if (clientEntries.length > 0) {
        await enqueueClientSettingsPersistence(async () => {
          await ensureClientSettingsHydrated();
          const unapplied = clientEntries.filter(
            ([key, entry]) => entry.setAt > readDeviceSettingReceipt(key),
          );
          if (unapplied.length === 0) return;
          const patch = Object.fromEntries(unapplied.map(([key, entry]) => [key, entry.value]));
          const previous = snapshotKeys(Object.keys(patch));
          const next = { ...getClientSettingsSnapshot(), ...patch };
          replaceClientSettingsSnapshot(next);
          try {
            await defaultClientSettingsPersistence(next);
          } catch (error) {
            revertFailedClientSettingsPatch(patch, previous);
            throw error;
          }
          for (const [key, entry] of unapplied) recordAppliedDeviceSetting(key, entry.setAt);
        }).catch(reportFailure);
      }
    }
    running = false;
  };
  const schedule = () => {
    pending = true;
    if (running) return;
    running = true;
    queueMicrotask(() => void adopt());
  };
  appAtomRegistry.subscribe(sharedDevicePublicationsAtom, schedule, { immediate: true });
  appAtomRegistry.subscribe(pendingDeviceSettingsSharesAtom, schedule);
  appAtomRegistry.subscribe(environmentThemeDefinitionsAtom, schedule);
}

export function __resetClientSettingsPersistenceForTests(): void {
  appliedDeviceSettings.clear();
  clientSettingsHydrationGeneration += 1;
  clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
  clientSettingsHydrationStatus = "pending";
  clientSettingsHydrationPromise = null;
  clientSettingsPersistenceQueue = Promise.resolve();
  deferredClientSettingsPatchCount = 0;
  unsubscribeOtherTabClientSettings?.();
  unsubscribeOtherTabClientSettings = null;
  clientSettingsListeners.clear();
  clientSettingsHydrationListeners.clear();
}

export function __setClientSettingsForTests(settings: ClientSettings): void {
  clientSettingsHydrationGeneration += 1;
  clientSettingsSnapshot = settings;
  clientSettingsHydrationStatus = "ready";
  clientSettingsHydrationPromise = null;
}
