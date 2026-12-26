import {
  addEverywhereEntries,
  type EverywhereEntry,
  type EverywhereSettings,
  fitEverywhereSettings,
  parseMachineEntryKey,
} from "@t3tools/contracts/everywhereSettings";
import { isSharedDeviceSettingTimeAllowed } from "@t3tools/contracts/settings";
import {
  EVERYWHERE,
  everywhereKey,
  isPowerEntry,
  newerEntries,
  parseEverywhereKey,
  sameValue,
  setEverywhereEntry,
} from "@t3tools/shared/everywhereSettings";
import * as DateTime from "effect/DateTime";
import type * as Schema from "effect/Schema";

/** A choice made in this app about a setting that gives power. */
export interface MadeHere {
  readonly entry: EverywhereEntry;
  /** For a machine made "the same as everywhere": the value the user saw there. */
  readonly everywhere?: EverywhereEntry;
}

/** What an app keeps of the values for everywhere. */
export interface AppCopy {
  readonly entries: EverywhereSettings;
  readonly madeHere: Readonly<Record<string, MadeHere>>;
}

export const EMPTY_COPY: AppCopy = { entries: {}, madeHere: {} };

const sameEntry = (left: EverywhereEntry | undefined, right: EverywhereEntry | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.setAt === right.setAt &&
  sameValue(left.value, right.value) &&
  sameValue(left.base, right.base);

/**
 * What this app may act on: an entry that gives power counts only when it was chosen in this app or
 * one of the user's own machines, `published`, holds the same one now.
 */
export function entriesToTrust(
  { entries, madeHere }: AppCopy,
  published: ReadonlyArray<EverywhereSettings>,
): EverywhereSettings {
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([key, entry]) =>
        !isPowerEntry(key) ||
        sameEntry(madeHere[key]?.entry, entry) ||
        published.some((held) => sameEntry(held[key], entry)),
    ),
  );
}

/**
 * What this app takes from its entries. One that decides here but is not trusted leaves things as
 * they are, so that a value kept on this machine never gives way to the one for everywhere.
 */
export function valueToApply(
  entries: EverywhereSettings,
  trusted: EverywhereSettings,
  setting: string,
  machineId: string | null,
): Schema.Json | undefined {
  const own =
    machineId === null ? undefined : everywhereKey(setting, { kind: "machine", id: machineId });
  return trusted[own !== undefined && entries[own]?.value !== undefined ? own : setting]?.value;
}

/** A value for everywhere that nobody chose: what the machines have when the first one differs. */
export const filledIn = (
  { entries, madeHere }: AppCopy,
  setting: string,
  value: Schema.Json,
  now: number,
): AppCopy => ({
  entries: setEverywhereEntry(entries, setting, EVERYWHERE, value, { now, base: value }),
  madeHere,
});

/** `entries` after a change made in this app; without this, an entry counts as received. */
export function copyWithChange(copy: AppCopy, entries: EverywhereSettings): AppCopy {
  const madeHere: Record<string, MadeHere> = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (!isPowerEntry(key)) continue;
    const made = copy.madeHere[key];
    if (sameEntry(made?.entry, entry)) madeHere[key] = made!;
    else if (!sameEntry(copy.entries[key], entry)) {
      const { setting, scope } = parseEverywhereKey(key);
      const everywhere =
        scope.kind === "machine" && entry.value === undefined ? entries[setting] : undefined;
      madeHere[key] = { entry, ...(everywhere === undefined ? {} : { everywhere }) };
    }
  }
  return { entries, madeHere };
}

/**
 * Whether a server that took `sent` and now holds `held` left out what was said about a machine for
 * its date alone: its clock and this device's are more than a day apart.
 */
export const leftOutForItsDate = (sent: EverywhereSettings, held: EverywhereSettings): boolean =>
  Object.entries(newerEntries(sent, held)).some(
    ([key, entry]) =>
      parseMachineEntryKey(key) !== null &&
      addEverywhereEntries(held, { [key]: entry })[key] === entry,
  );

/** Dates that were ahead by a wrong clock, now that it is right, would keep an entry from being sent. */
export function withPossibleDates(entries: EverywhereSettings, now: number): EverywhereSettings {
  const setAt = DateTime.formatIso(DateTime.makeUnsafe(now));
  const all = Object.entries(entries);
  const isAhead = ([key, entry]: (typeof all)[number]) =>
    parseMachineEntryKey(key) !== null && !isSharedDeviceSettingTimeAllowed(entry.setAt, now);
  return all.some(isAhead)
    ? Object.fromEntries(
        all.map((item) => (isAhead(item) ? [item[0], { ...item[1], setAt }] : item)),
      )
    : entries;
}

/** Why a change cannot be kept: other machines would leave it out without a word. */
export function whyNotKept(
  before: EverywhereSettings,
  after: EverywhereSettings,
): "tooLong" | "noRoom" | null {
  const changed = Object.entries(after).filter(([key, entry]) => before[key] !== entry);
  if (changed.some(([key, entry]) => addEverywhereEntries({}, { [key]: entry })[key] !== entry)) {
    return "tooLong";
  }
  const others = Object.fromEntries(Object.entries(before).filter(([key]) => key in after));
  const kept = addEverywhereEntries(others, Object.fromEntries(changed));
  return changed.every(([key, entry]) => kept[key] === entry) ? null : "noRoom";
}

/**
 * What to send to one of the user's machines. Connecting gives the app power over a machine, never
 * the machine over the app's others: an entry that gives power goes out only when it was chosen in
 * this app, whatever another machine published.
 */
export function entriesToSend(input: {
  readonly copy: AppCopy;
  readonly machineId: string;
  /** What the machine has. */
  readonly held: EverywhereSettings;
  /** What it was already sent over this connection. */
  readonly sent: EverywhereSettings;
  readonly now: number;
}): EverywhereSettings {
  const { entries, madeHere } = input.copy;
  const chosenHere = (key: string, entry: EverywhereEntry) => {
    if (sameEntry(madeHere[key]?.entry, entry)) return true;
    const own = everywhereKey(key, { kind: "machine", id: input.machineId });
    return (
      parseEverywhereKey(key).scope.kind === "everywhere" &&
      sameEntry(madeHere[own]?.entry, entries[own]) &&
      sameEntry(madeHere[own]?.everywhere, entry)
    );
  };
  // One that does not fit would have the server refuse all of them.
  return fitEverywhereSettings(
    Object.fromEntries(
      Object.entries(newerEntries(newerEntries(entries, input.held), input.sent)).filter(
        ([key, entry]) =>
          isSharedDeviceSettingTimeAllowed(entry.setAt, input.now) &&
          (!isPowerEntry(key) || chosenHere(key, entry)),
      ),
    ),
  );
}
