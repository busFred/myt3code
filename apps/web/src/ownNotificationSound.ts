import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { randomUUID } from "./lib/utils";

/**
 * The sound file the user brought, on this computer only. The database holds the file, and local
 * storage says which one it is, which other windows of the app hear about.
 */
export const OWN_SOUND_STORAGE_KEY = "t3code:own-notification-sound:v1";
export const OwnSound = Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String }));
export type OwnSound = typeof OwnSound.Type;

const DATABASE_NAME = "t3code:notification-sounds";
const STORE_NAME = "files";

export const readOwnSound = (): OwnSound =>
  readLocalStorageValue(OWN_SOUND_STORAGE_KEY, null, OwnSound);

function request<T>(run: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const pending = run();
    pending.addEventListener("success", () => resolve(pending.result));
    pending.addEventListener("error", () => reject(pending.error));
  });
}

async function withFiles<T>(
  mode: IDBTransactionMode,
  run: (files: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await request(() => {
    const opening = indexedDB.open(DATABASE_NAME, 1);
    opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore(STORE_NAME));
    return opening;
  });
  const result = await request(() =>
    run(database.transaction(STORE_NAME, mode).objectStore(STORE_NAME)),
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  database.close();
  if ("error" in result) throw result.error;
  return result.value;
}

export const readOwnSoundFile = (id: string): Promise<ArrayBuffer | undefined> =>
  withFiles<ArrayBuffer | undefined>("readonly", (files) => files.get(id));

/** Replaces the file. Rejects when the browser cannot store it. */
export async function saveOwnSound(name: string, data: ArrayBuffer): Promise<void> {
  const previous = readOwnSound();
  const id = randomUUID();
  await withFiles("readwrite", (files) => files.put(data, id));
  writeLocalStorageValue(OWN_SOUND_STORAGE_KEY, { id, name }, null, OwnSound);
  if (previous) await withFiles("readwrite", (files) => files.delete(previous.id));
}
