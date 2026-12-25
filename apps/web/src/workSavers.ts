/** Writes one kind of text the user typed; false when it could not. */
type WorkSaver = () => boolean | Promise<boolean>;

/** Apart from `saveWork.ts`, which imports the connection runtime: a part that saves needs only this. */
export const workSavers = new Set<WorkSaver>();

export const addWorkSaver = (saver: WorkSaver) => void workSavers.add(saver);
