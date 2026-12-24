import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

const MAX_ENTRIES = 4_000;
const MAX_KEY_LENGTH = 640;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;

const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value) ?? "").length;

const SetAt = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const time = DateTime.make(value);
    return Option.isSome(time) && DateTime.formatIso(time.value) === value;
  }),
);

export const EverywhereEntry = Schema.Struct({
  /** The setting's JSON form. Absent on a machine or project: the same as everywhere again. */
  value: Schema.optionalKey(Schema.Json),
  setAt: SetAt,
  /**
   * Only on a value for everywhere: what counted as "everywhere" before anyone set it. A machine
   * that meets the setting for the first time follows when it holds this, else keeps its own value.
   */
  base: Schema.optionalKey(Schema.Json),
});
export type EverywhereEntry = typeof EverywhereEntry.Type;

/**
 * Settings by where they apply: `wordWrap` everywhere, `wordWrap@machine:<environment id>` and
 * `wordWrap@project:<project key>` for differences. `client.` marks an app's own setting. Every
 * server and app keeps a copy, and the newest `setAt` of each key wins.
 */
const Entries = Schema.Record(Schema.String, EverywhereEntry);

const KEY = /^[a-z][a-zA-Z0-9._-]{0,95}(@(machine|project):.+)?$/s;
const isEntry = Schema.is(EverywhereEntry);
const fits = (key: string, entry: EverywhereEntry) =>
  key.length <= MAX_KEY_LENGTH && KEY.test(key) && bytes(entry) <= MAX_VALUE_BYTES;

export const EverywhereSettings = Entries.check(
  Schema.isMaxProperties(MAX_ENTRIES),
  Schema.makeFilter(
    (entries) =>
      Object.entries(entries).every(([key, entry]) => fits(key, entry)) &&
      bytes(entries) <= MAX_TOTAL_BYTES,
  ),
);
export type EverywhereSettings = typeof EverywhereSettings.Type;
const isEverywhereSettings: (entries: EverywhereSettings) => boolean =
  Schema.is(EverywhereSettings);

/** Within the limits, dropping the oldest entries first. */
export function fitEverywhereSettings(entries: EverywhereSettings): EverywhereSettings {
  if (isEverywhereSettings(entries)) return entries;
  const kept: Record<string, EverywhereEntry> = {};
  let count = 0;
  let total = 2;
  for (const [key, entry] of Object.entries(entries).sort(([, left], [, right]) =>
    right.setAt.localeCompare(left.setAt),
  )) {
    if (count === MAX_ENTRIES) break;
    const size = bytes({ [key]: entry });
    if (!fits(key, entry) || total + size > MAX_TOTAL_BYTES) continue;
    kept[key] = entry;
    count += 1;
    total += size;
  }
  return kept;
}

/** Drops an entry it cannot read, so a hand edit or a newer version cannot reset all settings. */
export const ReadableEverywhereSettings = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.decodeTo(
    Entries,
    SchemaTransformation.transform<EverywhereSettings, Readonly<Record<string, unknown>>>({
      decode: (raw) => {
        const readable: Record<string, EverywhereEntry> = {};
        for (const [key, entry] of Object.entries(raw)) if (isEntry(entry)) readable[key] = entry;
        return fitEverywhereSettings(readable);
      },
      encode: (entries) => entries,
    }),
  ),
);

/** Two linked machines bring each other up to date: each sends what it has and keeps the newest. */
export const PeerLinkEverywhereRequest = Schema.Struct({ entries: ReadableEverywhereSettings });
export type PeerLinkEverywhereRequest = typeof PeerLinkEverywhereRequest.Type;
export const PeerLinkEverywhereResponse = Schema.Struct({ entries: ReadableEverywhereSettings });
export type PeerLinkEverywhereResponse = typeof PeerLinkEverywhereResponse.Type;
