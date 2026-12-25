/**
 * The windows this page draws. The user can work in one for hours without touching the main
 * window, so what asks whether they are here listens in all of them.
 */
interface AppListener {
  readonly type: string;
  readonly listener: (event: Event) => void;
  readonly options: AddEventListenerOptions;
}

const views = new Set<Window>();
const listeners = new Set<AppListener>();

export function addAppWindow(view: Window): void {
  views.add(view);
  for (const { type, listener, options } of listeners)
    view.addEventListener(type, listener, options);
}

export function removeAppWindow(view: Window): void {
  if (!views.delete(view)) return;
  for (const { type, listener, options } of listeners)
    view.removeEventListener(type, listener, options);
}

/** Listens on the main window and on every other one, open now or later. */
export function listenInAppWindows(
  type: string,
  listener: (event: Event) => void,
  options: AddEventListenerOptions = {},
): () => void {
  const entry = { type, listener, options };
  listeners.add(entry);
  for (const view of [window, ...views]) view.addEventListener(type, listener, options);
  return () => {
    listeners.delete(entry);
    for (const view of [window, ...views]) view.removeEventListener(type, listener, options);
  };
}

export const appDocuments = (): ReadonlyArray<Document> => [
  document,
  ...Array.from(views, (view) => view.document),
];

export const appHasFocus = () =>
  document.hasFocus() || [...views].some((view) => view.document.hasFocus());
