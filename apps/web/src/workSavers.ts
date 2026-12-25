/** Writes one kind of text the user typed; false when it could not. */
type WorkSaver = () => boolean | Promise<boolean>;

/** Apart from `saveWork.ts`, which imports the connection runtime: a part that saves needs only this. */
export const workSavers = new Set<WorkSaver>();

export const addWorkSaver = (saver: WorkSaver) => void workSavers.add(saver);

type HoldsText = () => boolean;

const unsentTexts = new Set<HoldsText>();

/**
 * For text the user typed that lives only in this page's memory, so it also counts while its field
 * is not on the page. `holds` says whether there is any now. Returns how to stop asking.
 */
export function addUnsentText(holds: HoldsText): () => void {
  unsentTexts.add(holds);
  return () => void unsentTexts.delete(holds);
}

export const holdsUnsentText = () => Array.from(unsentTexts).some((holds) => holds());
