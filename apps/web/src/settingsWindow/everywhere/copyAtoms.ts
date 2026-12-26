import * as Atom from "effect/reactivity/Atom";

import { type AppCopy, EMPTY_COPY } from "./appCopy";

// Apart from the store, which asks which machines are the user's, and that asks these entries.

/** This app's copy, kept so that it also carries changes to machines that were off. */
export const copyAtom = Atom.make<AppCopy>(EMPTY_COPY).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-everywhere-copy"),
);

export const everywhereEntriesAtom = Atom.make((get) => get(copyAtom).entries).pipe(
  Atom.withLabel("web-everywhere-entries"),
);

/** False until this app has read the copy it saved, so what is missing may only be unread. */
export const everywhereLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-everywhere-loaded"),
);
