import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  EverywhereEntry,
  type EverywhereSettings,
  ReadableEverywhereSettings,
} from "@t3tools/contracts/everywhereSettings";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  ClientSettingsFields,
  type ClientSettings,
  type ClientSettingsPatch,
  DEFAULT_CLIENT_SETTINGS,
} from "@t3tools/contracts/settings";
import { withoutOwnWord } from "@t3tools/shared/everywhereMachines";
import {
  EVERYWHERE,
  type EverywhereScope,
  everywhereKey,
  isClientSetting,
  keepOwnValues,
  mergeEverywhere,
  newerEntries,
  projectOverridePatch,
  readDefault,
  serverSettingPatch,
  setEverywhereEntry,
  valueOnMachine,
  withoutSpentEntries,
} from "@t3tools/shared/everywhereSettings";
import { CLIENT_SETTING_TRAVEL } from "@t3tools/shared/everywhereSettingLists";
import * as Schema from "effect/Schema";
import { mSource as m, msg } from "gt-react";
import * as Atom from "effect/reactivity/Atom";

import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { isLoopbackHostname } from "~/environments/primary/target";
import {
  hasRejectedLocalStorageValue,
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
  setClientSettingsPatchListener,
  startSharedDeviceSettingsAdoption,
  subscribeClientSettings,
} from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "~/state/presentation";
import { hostEnvironmentIdAtom, primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { isLeftOut, isOwnerSession, isOwnMachine } from "~/state/ownMachines";
import { addWorkSaver } from "~/workSavers";
import { environmentThemeDefinitionsAtom } from "~/themePalette";

import {
  type AppCopy,
  copyWithChange,
  EMPTY_COPY,
  entriesToSend,
  entriesToTrust,
  filledIn,
  leftOutForItsDate,
  valueToApply,
  whyNotKept,
  withPossibleDates,
} from "./appCopy";
import { copyAtom, everywhereLoadedAtom } from "./copyAtoms";
import { isLocalKey, LOCAL_KEYS, type LocalKey, localSetting } from "./localSettings";
import { commonValue, type EverywhereMachine } from "./scopes";

export { everywhereEntriesAtom, everywhereLoadedAtom } from "./copyAtoms";

type Json = Schema.Json;

const clientSettingChecks = new Map(
  Object.entries(ClientSettingsFields.fields)
    .filter(([key]) => CLIENT_SETTING_TRAVEL[key as keyof ClientSettings] !== "here")
    .map(([key, schema]) => [key, Schema.is(schema)]),
);

const clientSetting = (key: string) => `client.${key}`;
const clientKey = (setting: string) => setting.slice("client.".length);

export function readClientSetting(setting: string): Json | undefined {
  const key = clientKey(setting);
  if (!isClientSetting(setting)) return undefined;
  if (isLocalKey(key)) return localSetting(key).read();
  return clientSettingChecks.has(key)
    ? (getClientSettings()[key as keyof ClientSettings] as Json)
    : undefined;
}

/** T3 Code's own value of a setting, to go back to. */
export function standardValue(setting: string): Json | undefined {
  if (!isClientSetting(setting)) return readDefault(setting);
  const key = clientKey(setting);
  return isLocalKey(key)
    ? localSetting(key).standard
    : (DEFAULT_CLIENT_SETTINGS[key as keyof ClientSettings] as Json | undefined);
}

const startValues = new Map<string, Json>();
const defaultOf = (setting: string) =>
  startValues.get(setting) ??
  (DEFAULT_CLIENT_SETTINGS[clientKey(setting) as keyof ClientSettings] as Json | undefined);

const STORAGE_KEY = "t3code:everywhere:v1";
const Stored = Schema.Struct({
  entries: ReadableEverywhereSettings,
  madeHere: Schema.Record(
    Schema.String,
    Schema.Struct({ entry: EverywhereEntry, everywhere: Schema.optionalKey(EverywhereEntry) }),
  ),
  /** This app was installed with everywhere: what is still at its default follows. */
  isNew: Schema.Boolean,
});
const NOTHING_STORED: typeof Stored.Type = { ...EMPTY_COPY, isNew: false };

let isNew = false;
let started = false;

/** Which machine this app counts as. Null in a browser that may run on any computer. */
function thisMachineId(
  get: <A>(atom: Atom.Atom<A>) => A = (atom) => appAtomRegistry.get(atom),
): string | null {
  const primary = get(primaryEnvironmentIdAtom);
  if (isElectron) return primary ?? get(hostEnvironmentIdAtom);
  return isLoopbackHostname(window.location.hostname) ? primary : null;
}

const readCopy = () => appAtomRegistry.get(copyAtom);
const readEntries = () => readCopy().entries;

const connectedPublicationsAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    return config?.environment.capabilities.everywhereSettings === true &&
      isOwnMachine(environmentId, get)
      ? [{ environmentId, entries: config.settings.everywhere }]
      : [];
  }),
).pipe(Atom.withLabel("web-everywhere-publications"));

// Per connection, what was already sent, so a server that refuses an entry is not asked again.
const sent = new Map<EnvironmentId, EverywhereSettings>();
/** Said once for each, until it takes something again. */
const refusing = new Set<EnvironmentId>();
const wrongClock = new Set<EnvironmentId>();

function sendNewer(): void {
  const publications = appAtomRegistry.get(connectedPublicationsAtom);
  const connected = new Set(publications.map(({ environmentId }) => environmentId));
  for (const environmentId of sent.keys()) {
    if (!connected.has(environmentId)) sent.delete(environmentId);
  }
  const now = Date.now();
  for (const { environmentId, entries } of publications) {
    const before = sent.get(environmentId) ?? {};
    const newer = entriesToSend({
      copy: readCopy(),
      machineId: environmentId,
      held: entries,
      sent: before,
      now,
    });
    if (Object.keys(newer).length === 0) continue;
    sent.set(environmentId, { ...before, ...newer });
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { everywhere: newer } } },
      { reportFailure: false },
    ).then((result) => {
      if (result._tag === "Success") {
        refusing.delete(environmentId);
        if (!leftOutForItsDate(newer, result.value.everywhere)) wrongClock.delete(environmentId);
        else if (!wrongClock.has(environmentId)) {
          wrongClock.add(environmentId);
          const label = appAtomRegistry.get(
            environmentPresentations.presentationAtom(environmentId),
          )?.entry.target.label;
          toastManager.add({
            type: "error",
            title: m(
              msg`${{ machine: label ?? environmentId }} did not note that you removed or added a machine`,
            ),
            description: m(
              msg(
                "Its clock and the clock of this device are more than a day apart. Set the wrong one right, then open T3 Code here again.",
              ),
            ),
          });
        }
        return;
      }
      // Tried again with the next change or connection.
      sent.delete(environmentId);
      if (isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result)) return;
      const machine = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
      if (machine?.connection.phase !== "connected" || refusing.has(environmentId)) return;
      refusing.add(environmentId);
      toastManager.add({
        type: "error",
        title: m(msg`${{ machine: machine.entry.target.label }} did not save your settings`),
        description: atomCommandFailureMessage(result, m),
      });
    });
  }
}

/** Saves a change made in this app, or says why not, unless the caller does with its own words. */
function commitChange(before: AppCopy, after: AppCopy, quiet = false): boolean {
  const reason = whyNotKept(before.entries, after.entries);
  if (reason === null) {
    commit(after);
    return true;
  }
  if (quiet) return false;
  toastManager.add({
    type: "error",
    title: m(msg("Not saved")),
    description:
      reason === "tooLong"
        ? m(msg("This is too long. Shorten it to about 60,000 characters, then save it again."))
        : m(
            msg(
              "There is no more room. Set some machines or projects back to the same as everywhere, then save again.",
            ),
          ),
  });
  return false;
}

/** The changes this module makes itself are not choices to record. */
let applying = false;
const lastLocalValues = new Map<LocalKey, string>();

/** The entries without those that give power and come from nobody the user trusts. */
export const readTrustedEntries = (copy = readCopy()): EverywhereSettings =>
  entriesToTrust(
    copy,
    appAtomRegistry.get(connectedPublicationsAtom).map(({ entries }) => entries),
  );

function applyHere(): void {
  const entries = readEntries();
  const trusted = readTrustedEntries();
  const machineId = thisMachineId();
  putInPlace(
    Object.keys(entries).flatMap((setting) => {
      if (!isClientSetting(setting) || setting.includes("@")) return [];
      const value = valueToApply(entries, trusted, setting, machineId);
      return value === undefined ? [] : [[setting, value] as const];
    }),
  );
}

function putInPlace(values: ReadonlyArray<readonly [setting: string, value: Json]>): void {
  const patch: Record<string, unknown> = {};
  applying = true;
  try {
    for (const [setting, value] of values) {
      const key = clientKey(setting);
      const current = readClientSetting(setting);
      if (current === undefined) continue;
      if (canonicalizeJson(value) === canonicalizeJson(current)) continue;
      if (isLocalKey(key)) {
        localSetting(key).apply(value);
        lastLocalValues.set(key, canonicalizeJson(localSetting(key).read()));
      } else if (clientSettingChecks.get(key)?.(value)) patch[key] = value;
    }
    if (Object.keys(patch).length > 0) {
      void persistClientSettingsPatch(patch as ClientSettingsPatch);
    }
  } finally {
    applying = false;
  }
}

function commit(copy: AppCopy): void {
  if (copy.entries !== readEntries()) {
    appAtomRegistry.set(copyAtom, copy);
    writeCopy(copy);
  }
  applyHere();
  sendNewer();
}

/** Newer entries from the user's machines or another window. */
function take(incoming: EverywhereSettings): void {
  const { entries: known, madeHere } = latestCopy();
  const merged = mergeEverywhere(known, incoming, Date.now());
  const machineId = thisMachineId();
  commit({
    madeHere,
    entries:
      merged === known || machineId === null
        ? merged
        : keepOwnValues({
            known,
            entries: merged,
            machineId,
            read: readClientSetting,
            defaultOf: isNew ? defaultOf : undefined,
          }),
  });
}

const writeCopy = (copy: AppCopy) =>
  writeLocalStorageValue(STORAGE_KEY, { ...copy, isNew }, NOTHING_STORED, Stored, {
    keepRejected: true,
  });

// What the servers have not taken yet is only in this copy, and its storage can be full.
addWorkSaver(() => {
  if (!hasRejectedLocalStorageValue(STORAGE_KEY)) return true;
  writeCopy(readCopy());
  return !hasRejectedLocalStorageValue(STORAGE_KEY);
});

const readStored = () => readLocalStorageValue(STORAGE_KEY, NOTHING_STORED, Stored);

/** Another window may have written since this one last read. */
function latestCopy(): AppCopy {
  const copy = readCopy();
  const stored = readStored();
  const now = Date.now();
  const entries = withoutSpentEntries(mergeEverywhere(copy.entries, stored.entries, now), now);
  return entries === copy.entries
    ? copy
    : { entries, madeHere: { ...copy.madeHere, ...stored.madeHere } };
}

/**
 * A setting changed in the app itself, such as the theme from the command palette: it applies
 * everywhere, or to this machine when that has its own value.
 */
function recordHere(key: string, value: Json, before: Json | undefined): void {
  const setting = clientSetting(key);
  const copy = latestCopy();
  const { entries } = copy;
  const machineId = thisMachineId();
  const current = valueOnMachine(entries, setting, machineId);
  if (current !== undefined && canonicalizeJson(current) === canonicalizeJson(value)) return;
  const differs =
    machineId !== null &&
    entries[everywhereKey(setting, { kind: "machine", id: machineId })]?.value !== undefined;
  const isKept = commitChange(
    copy,
    copyWithChange(
      copy,
      setEverywhereEntry(
        entries,
        setting,
        differs ? { kind: "machine", id: machineId } : EVERYWHERE,
        value,
        { now: Date.now(), base: before },
      ),
    ),
  );
  if (isKept || before === undefined) return;
  // Otherwise the next change from elsewhere would undo it, long after the message. The app is
  // still saving the refused value, so this has to come after that.
  queueMicrotask(() => putInPlace([[setting, before]]));
}

function recordLocalChange(key: LocalKey): void {
  const value = localSetting(key).read();
  if (value === undefined) return;
  const text = canonicalizeJson(value);
  const before = lastLocalValues.get(key);
  if (before === text) return;
  lastLocalValues.set(key, text);
  if (!applying) recordHere(key, value, before === undefined ? undefined : JSON.parse(before));
}

const isEntry = Schema.is(EverywhereEntry);

/**
 * Runs `adopt`, which takes a theme an agent set on a server, and dates the change as the agent's,
 * so a choice someone made since then stays.
 */
export function adoptAsOf<A>(setAt: string, adopt: () => A): A {
  if (!started) return adopt();
  applying = true;
  let result: A;
  try {
    result = adopt();
  } finally {
    applying = false;
  }
  const changed: Record<string, EverywhereEntry> = {};
  for (const key of ["theme", "appearanceMode"] as const) {
    const value = localSetting(key).read();
    if (value === undefined) continue;
    const text = canonicalizeJson(value);
    if (lastLocalValues.get(key) === text) continue;
    lastLocalValues.set(key, text);
    const entry = { value, setAt };
    if (isEntry(entry)) changed[clientSetting(key)] = entry;
  }
  if (Object.keys(changed).length > 0) take(changed);
  return result;
}

/** The user's machines, also ones that are off; a connected machine of someone else is left out. */
export const everywhereMachinesAtom = Atom.make((get): ReadonlyArray<EverywhereMachine> => {
  const presentations = get(environmentPresentations.presentationsAtom);
  const hereId = thisMachineId(get);
  return [...presentations].flatMap(([environmentId, { entry, connection, serverConfig }]) => {
    const connected = connection.phase === "connected" && serverConfig !== null;
    // Off, a machine can't say what this app may do there, but the user's list still counts.
    if (
      isLeftOut(environmentId, get) ||
      (connected && !isOwnerSession(get(environmentSession.sessionStateAtom(environmentId))))
    ) {
      return [];
    }
    return [
      {
        id: environmentId,
        label: entry.target.label,
        here: environmentId === hereId,
        settings: connected ? serverConfig.settings : null,
        // Unknown while it was never connected; then the entry waits until it can take it.
        keepsEverywhere:
          serverConfig === null ||
          serverConfig.environment.capabilities.everywhereSettings === true,
      },
    ];
  });
}).pipe(Atom.withLabel("web-everywhere-machines"));

/** An older version keeps only its own values; it is set with an ordinary patch while connected. */
function setOlderMachine(environmentId: EnvironmentId, patch: ServerSettingsPatch | null): void {
  if (patch === null) return;
  void runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateSettings,
    { environmentId, input: { patch } },
    { reportFailure: true },
  );
}

/** Sets `setting` everywhere. Machines and projects with their own value keep it. */
export function setEverywhere(setting: string, value: Json): void {
  setDifference(setting, EVERYWHERE, value);
}

/** A project's copies on machines with an older version, which take an ordinary patch. */
export function setProjectOnOlderMachines(
  copies: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly projectId: ProjectId }>,
  setting: string,
  value: Json | undefined,
): void {
  const machines = appAtomRegistry.get(everywhereMachinesAtom);
  for (const { environmentId, projectId } of copies) {
    const machine = machines.find(({ id }) => id === environmentId);
    if (machine === undefined || machine.keepsEverywhere || machine.settings === null) continue;
    const own: Record<string, unknown> = {
      ...machine.settings.projectSettingsOverrides[projectId],
    };
    if (value === undefined) delete own[setting];
    else Object.assign(own, projectOverridePatch(setting, value));
    setOlderMachine(environmentId, {
      projectSettingsOverrides: { [projectId]: Object.keys(own).length === 0 ? null : own },
    });
  }
}

export interface EverywhereChange {
  readonly setting: string;
  readonly scope: EverywhereScope;
  readonly value: Json | undefined;
  /** What applied before, for a setting the machines' settings do not hold. */
  readonly base?: Json | undefined;
}

/** Gives one machine or project its own value; `undefined` makes it the same as everywhere. */
export function setDifference(
  setting: string,
  scope: EverywhereScope,
  value: Json | undefined,
): void {
  setDifferences([{ setting, scope, value }]);
}

const withoutValue = (
  entries: EverywhereSettings,
  setting: string,
  setAt: string,
): EverywhereSettings => ({ ...entries, [setting]: { setAt } });

/** Several changes at once, in order, saved and sent as one. */
export function setDifferences(changes: ReadonlyArray<EverywhereChange>): void {
  const machines = appAtomRegistry.get(everywhereMachinesAtom);
  const now = Date.now();
  let copy = latestCopy();
  const start = copy;
  const latest = copy.entries;
  const trusted = readTrustedEntries(copy);
  const onOlderMachines: Array<() => void> = [];
  for (const { setting, scope, value, base } of changes) {
    let { entries } = copy;
    const received = entries[setting];
    if (received !== undefined && received === latest[setting] && trusted[setting] === undefined) {
      // Nothing is built on it; only its date counts, so that this change is the newer one.
      entries = withoutValue(entries, setting, received.setAt);
    }
    const shared = entries[setting]?.value;
    const before =
      shared !== undefined
        ? shared
        : base !== undefined
          ? base
          : isClientSetting(setting)
            ? readClientSetting(setting)
            : commonValue(setting, machines, thisMachineId());

    const target =
      scope.kind === "machine" ? machines.find(({ id }) => id === scope.id) : undefined;
    if (target !== undefined && !target.keepsEverywhere && !isClientSetting(setting)) {
      const next = value === undefined ? before : value;
      if (next !== undefined) {
        onOlderMachines.push(() => setOlderMachine(target.id, serverSettingPatch(setting, next)));
      }
      continue;
    }
    if (scope.kind === "everywhere") {
      // With one machine there is nothing to differ from.
      const only = machines.length === 1 ? machines[0] : undefined;
      const own = only && everywhereKey(setting, { kind: "machine", id: only.id });
      if (only && own && entries[own]?.value !== undefined) {
        entries = setEverywhereEntry(
          entries,
          setting,
          { kind: "machine", id: only.id },
          undefined,
          { now },
        );
      }
    } else if (entries[setting]?.value === undefined && before !== undefined) {
      // "The same" needs something to be the same as. The user did not choose that value.
      copy = filledIn({ entries, madeHere: copy.madeHere }, setting, before, now);
      entries = copy.entries;
    }
    copy = copyWithChange(
      copy,
      setEverywhereEntry(entries, setting, scope, value, { now, base: before }),
    );

    if (scope.kind !== "everywhere" || value === undefined || before === undefined) continue;
    for (const machine of machines) {
      if (machine.keepsEverywhere || machine.settings === null) continue;
      const own = commonValue(setting, [machine], null);
      if (own !== undefined && canonicalizeJson(own) === canonicalizeJson(before)) {
        onOlderMachines.push(() => setOlderMachine(machine.id, serverSettingPatch(setting, value)));
      }
    }
  }
  if (!commitChange(start, copy)) return;
  for (const write of onOlderMachines) write();
}

/** Follows an app setting, for its row. */
export function subscribeClientSetting(listener: () => void): () => void {
  const unsubscribes = [
    subscribeClientSettings(listener),
    ...LOCAL_KEYS.map((key) => localSetting(key).subscribe(listener)),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/** Runs for the life of the page. */
export async function startEverywhereSettings(hostLookup: Promise<unknown>): Promise<void> {
  // Which computer this is decides whose values are kept, and unread settings look like defaults.
  await hostLookup;
  await ensureClientSettingsHydrated();
  const hasStored = window.localStorage.getItem(STORAGE_KEY) !== null;
  const stored = readStored();
  isNew = hasStored
    ? stored.isNew
    : (await ensureLocalApi().persistence.getClientSettings()) === null;
  appAtomRegistry.set(copyAtom, {
    entries: withPossibleDates(stored.entries, Date.now()),
    madeHere: stored.madeHere,
  });
  if (!hasStored) {
    writeLocalStorageValue(STORAGE_KEY, { ...EMPTY_COPY, isNew }, NOTHING_STORED, Stored);
  }
  for (const key of LOCAL_KEYS) {
    const value = localSetting(key).read();
    if (value === undefined) continue;
    lastLocalValues.set(key, canonicalizeJson(value));
    startValues.set(clientSetting(key), value);
  }
  started = true;
  appAtomRegistry.set(everywhereLoadedAtom, true);

  setClientSettingsPatchListener((patch, previous) => {
    if (applying) return;
    for (const [key, value] of Object.entries(patch)) {
      if (clientSettingChecks.has(key)) recordHere(key, value as Json, previous[key] as Json);
    }
  });
  for (const key of LOCAL_KEYS) localSetting(key).subscribe(() => recordLocalChange(key));
  subscribeLocalStorageKey(STORAGE_KEY, () => {
    if (Object.keys(newerEntries(readStored().entries, readEntries())).length > 0) take({});
  });
  // A machine on an older version still shares once, with "Use on all my devices".
  // It replaces what this app holds, so that counts as the common value.
  startSharedDeviceSettingsAdoption((key, { value, setAt }) => {
    const setting = clientSetting(key);
    const base = readClientSetting(setting);
    if (value === null || base === undefined) return;
    take({ [setting]: { value, setAt, base } });
  });
  appAtomRegistry.subscribe(
    connectedPublicationsAtom,
    (publications) =>
      take(
        publications.reduce<EverywhereSettings>(
          (all, { environmentId, entries }) =>
            mergeEverywhere(all, withoutOwnWord(entries, environmentId), Date.now()),
          {},
        ),
      ),
    { immediate: true },
  );
  // A theme can only apply once its definition arrived.
  appAtomRegistry.subscribe(environmentThemeDefinitionsAtom, applyHere);
}

/**
 * Changes entries that are no setting, such as a workspace's. False when they were not kept: then
 * none of them were, so what must not be lost to another goes in a change of its own.
 */
export function changeEverywhereEntries(
  change: (entries: EverywhereSettings, now: number) => EverywhereSettings,
  { quiet = false }: { readonly quiet?: boolean } = {},
): boolean {
  const copy = latestCopy();
  return commitChange(copy, copyWithChange(copy, change(copy.entries, Date.now())), quiet);
}
