import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import {
  type KeybindingCommand,
  type KeybindingRule,
  MAX_KEYBINDINGS_COUNT,
} from "@t3tools/contracts/keybindings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { newerEntries, parseEverywhereKey } from "@t3tools/shared/everywhereSettings";
import {
  parseShortcutSetting,
  shortcutEntries,
  type ShortcutOs,
  shortcutsInFile,
  type SyncedShortcut,
  syncShortcuts,
} from "@t3tools/shared/everywhereShortcuts";
import {
  changedKeybindingCommands,
  type KeybindingBase,
  type SavedKeybinding,
} from "@t3tools/shared/keybindingPresets";
import { DEFAULT_KEYBINDINGS, parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

export interface EverywhereShortcuts<E> {
  readonly os: ShortcutOs;
  readonly read: Effect.Effect<
    {
      /** Null until the server has its id. */
      readonly machineId: string | null;
      readonly entries: EverywhereSettings;
      readonly isNew: boolean;
    },
    E
  >;
  /** Answers with what is held afterwards: an entry can be refused, such as for lack of room. */
  readonly save: (entries: EverywhereSettings) => Effect.Effect<EverywhereSettings, E>;
}

/** An entry of the keybindings file; `rule` is null for one this version cannot read. */
export interface KeybindingsFileEntry {
  readonly value: unknown;
  readonly rule: KeybindingRule | null;
  readonly own: boolean;
}

const Synced = Schema.Record(
  Schema.String,
  Schema.Struct({ inFile: Schema.String, value: Schema.Json }),
);
const SyncedJson = fromJsonStringPretty(Synced);
const decodeSynced = Schema.decodeEffect(SyncedJson);
const encodeSynced = Schema.encodeEffect(SyncedJson);

const savedOf = (entries: ReadonlyArray<KeybindingsFileEntry>): ReadonlyArray<SavedKeybinding> =>
  entries.flatMap(({ rule, own }) => (rule === null ? [] : [{ rule, own }]));

/**
 * The file with a command back at T3 Code's own keys, each where a fresh file has it: later rules
 * win a key, so at another place it could lose the key to other defaults. The user's rules for the
 * same key stay after it. Defaults in the file count as not changed, so a preset still applies.
 */
function withDefaultKeys(
  file: ReadonlyArray<KeybindingsFileEntry>,
  command: KeybindingCommand,
): ReadonlyArray<KeybindingsFileEntry> {
  const changed = changedKeybindingCommands(savedOf(file));
  const keyOf = (rule: KeybindingRule) => parseKeybindingShortcut(rule.key)?.key;
  let entries = file;
  for (const [index, rule] of DEFAULT_KEYBINDINGS.entries()) {
    if (rule.command !== command) continue;
    const earlier = DEFAULT_KEYBINDINGS.slice(0, index);
    const after = entries.findLastIndex((entry) =>
      earlier.some(
        ({ command: other, key, when }) =>
          entry.rule?.command === other && entry.rule.key === key && entry.rule.when === when,
      ),
    );
    const users = entries.findIndex(
      (entry) =>
        entry.rule !== null && changed.has(entry.rule.command) && keyOf(entry.rule) === keyOf(rule),
    );
    const at = users === -1 ? after + 1 : Math.min(after + 1, users);
    entries = [...entries.slice(0, at), { rule, own: false, value: rule }, ...entries.slice(at)];
  }
  return entries;
}

/**
 * Brings the keybindings file and the shortcuts for this operating system together. Entries of the
 * file it cannot read stay. `migrated` takes the file as it is: an update of T3 Code changed it.
 */
export const syncKeybindingsFile = Effect.fn("keybindings.syncEverywhere")(function* <E, R>(input: {
  readonly everywhere: EverywhereShortcuts<E>;
  readonly syncedPath: string;
  readonly base: KeybindingBase;
  readonly load: Effect.Effect<ReadonlyArray<KeybindingsFileEntry>, E, R>;
  readonly write: (entries: ReadonlyArray<unknown>) => Effect.Effect<void, E, R>;
  readonly migrated: boolean;
}) {
  const { everywhere, syncedPath, base } = input;
  const { machineId, entries: all, isNew } = yield* everywhere.read;
  if (machineId === null) return;
  const entries = shortcutEntries(all, everywhere.os, machineId);
  if (Object.keys(entries).length === 0) return;

  const fs = yield* FileSystem.FileSystem;
  const stored: Readonly<Record<string, SyncedShortcut>> = yield* fs
    .readFileString(syncedPath)
    .pipe(
      Effect.flatMap(decodeSynced),
      Effect.orElseSucceed(() => ({})),
    );
  let file = yield* input.load;
  const saved = savedOf(file);
  const synced = input.migrated
    ? Object.fromEntries(
        Object.entries(stored).map(([command, entry]) => [
          command,
          { ...entry, inFile: shortcutsInFile(saved, command as KeybindingCommand) },
        ]),
      )
    : stored;
  const result = syncShortcuts({
    entries,
    synced,
    saved,
    base,
    os: everywhere.os,
    machineId,
    isNew,
    now: DateTime.toEpochMillis(yield* DateTime.now),
  });

  const own = newerEntries(result.entries, entries);
  const held = Object.keys(own).length > 0 ? yield* everywhere.save(own) : own;
  // Not recorded as agreed, so they are tried again instead of being replaced.
  const waiting = new Set(
    Object.keys(newerEntries(own, held)).flatMap(
      (key) => parseShortcutSetting(parseEverywhereKey(key).setting)?.command ?? [],
    ),
  );
  for (const command of result.toWrite) {
    const kept = file.filter(({ rule }) => rule?.command !== command);
    const shortcuts = result.values.get(command) ?? null;
    const changed =
      shortcuts === null
        ? withDefaultKeys(kept, command)
        : [
            ...kept,
            ...shortcuts.map((shortcut) => {
              const rule = { ...shortcut, command };
              return { rule, own: true, value: { ...rule, own: true } };
            }),
          ];
    if (changed.length > MAX_KEYBINDINGS_COUNT) {
      waiting.add(command);
      yield* Effect.logWarning("No room in the keybindings file for a shortcut set elsewhere", {
        command,
      });
      continue;
    }
    file = changed;
  }
  if ([...result.toWrite].some((command) => !waiting.has(command)))
    yield* input.write(file.map(({ value }) => value));

  const now = savedOf(file);
  const next: Record<string, SyncedShortcut> = { ...synced };
  for (const [command, value] of result.values) {
    if (!waiting.has(command)) next[command] = { inFile: shortcutsInFile(now, command), value };
  }
  if (canonicalizeJson(next) === canonicalizeJson(stored)) return;
  yield* writeFileStringAtomically({
    filePath: syncedPath,
    contents: `${yield* encodeSynced(next)}\n`,
  });
});
