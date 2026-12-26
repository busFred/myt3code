import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type EverywhereSettings, machineEntryKey } from "@t3tools/contracts/everywhereSettings";
import { removalNotes, setRemovalNote } from "@t3tools/shared/everywhereMachines";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { type MachineRemoval, removalWaitsFor } from "./machineRemoval";

/** A removal nobody finished in this time counts as given up: its device may be gone too. */
const NOTE_DAYS = 30;
/** What fits a note of 4 KB. */
const MAX_WAITING = 24;
const MAX_LABEL = 60;
const CLIENT_PREFIX = "client:";

const RemovalNote = Schema.Struct({
  name: Schema.String,
  waiting: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
});
const decode = Schema.decodeUnknownOption(RemovalNote);

/**
 * An open removal as the user's other devices see it. It only shows a line and keeps the machine
 * from being linked again: finishing it takes the user's click, and one that went away proves
 * nothing.
 */
export interface SharedRemoval {
  /** What the note is about: there is one per machine, whoever wrote it. */
  readonly id: string;
  readonly name: string;
  readonly environmentId: EnvironmentId | null;
  readonly waiting: (typeof RemovalNote.Type)["waiting"];
}

/** One note per machine, or per removal of a phone or another client, which has no machine id. */
export const noteKey = (removal: Pick<MachineRemoval, "id" | "environmentId">): string =>
  removal.environmentId ?? `${CLIENT_PREFIX}${removal.id}`;

/** The removals other devices are still finishing, without the ones in `own`. */
export function readSharedRemovals(
  marks: EverywhereSettings,
  own: ReadonlyArray<MachineRemoval>,
  nowMillis: number,
): ReadonlyArray<SharedRemoval> {
  const ownKeys = new Set(own.map(noteKey));
  return removalNotes(marks).flatMap(({ machineId, note, setAt }) => {
    const read = Option.getOrNull(decode(note));
    return read === null ||
      read.waiting.length === 0 ||
      ownKeys.has(machineId) ||
      nowMillis - Date.parse(setAt) > NOTE_DAYS * 24 * 60 * 60_000
      ? []
      : [
          {
            id: machineId,
            environmentId: machineId.startsWith(CLIENT_PREFIX)
              ? null
              : EnvironmentId.make(machineId),
            ...read,
          },
        ];
  });
}

/** Tells the user's other devices what `removal` still waits for; nothing more once it is done. */
export function noteRemoval(
  entries: EverywhereSettings,
  removal: MachineRemoval,
  nowMillis: number,
): EverywhereSettings {
  const waiting = removalWaitsFor(removal);
  return setRemovalNote(
    entries,
    noteKey(removal),
    waiting.length === 0
      ? undefined
      : {
          name: removal.name.slice(0, MAX_LABEL),
          waiting: waiting.slice(0, MAX_WAITING).map(({ environmentId, label }) => ({
            environmentId,
            label: label.slice(0, MAX_LABEL),
          })),
        },
    nowMillis,
  );
}

/** Whether a note is there. One that was stopped on another device is not written again. */
export const hasNote = (entries: EverywhereSettings, removal: MachineRemoval): boolean =>
  entries[machineEntryKey({ fact: "removing", machineId: noteKey(removal) })]?.value !== undefined;

/** Whether another device says that the machine was taken back after `removal` began. */
export function wasTakenBack(entries: EverywhereSettings, removal: MachineRemoval): boolean {
  if (removal.environmentId === null) return false;
  const mark = entries[machineEntryKey({ fact: "removed", machineId: removal.environmentId })];
  return mark?.value === false && mark.setAt > removal.startedAt;
}
