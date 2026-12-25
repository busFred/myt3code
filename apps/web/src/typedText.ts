import { listenInAppWindows } from "./lib/appWindows";

type TextField = HTMLInputElement | HTMLTextAreaElement;

interface TypedField {
  /** Its text before the user's first change; null when only the change itself was seen. */
  before: string | null;
  /** Keeps a field that left the page, such as an earlier step, in mind while its form is there. */
  readonly form: Element | null;
  /** Kept, because a field that left the page has lost what was around it. */
  readonly savesWhenLeft: boolean;
  /** Nothing was typed since Enter or its form's submit, or since the field was left. */
  sent: boolean;
}

const TEXT_TYPES = new Set(["text", "url", "email", "tel", "password", "number", "date", "time"]);
// Searching and addresses pass by, and the hidden fields only catch keys for a terminal or a page.
const PASSING = "[role=searchbox], [data-passing-text], .sr-only, .xterm-helper-textarea";
/** The field itself says that its text is saved, such as one that saves with every key. */
const SAVED = "[data-text-saved=true]:not([data-saves-by-button] *)";
/** Saves when it is left, except on a screen with a button that saves. */
const SAVES_WHEN_LEFT =
  ":is([data-saves-when-left], [data-saves-when-left] *):not([data-saves-by-button] *)";
// A page shown in a dialog, such as Settings, stays open for long, so it does not hold its fields.
const DIALOG = "[role=dialog]:not([data-app-modal]), [role=alertdialog]";

const typed = new Map<TextField, TypedField>();

function textFieldOf(event: Event): TextField | null {
  // The page also draws other windows, whose elements are of another window's classes.
  const field = event.composedPath()[0] as Element | undefined;
  const isField =
    field?.localName === "textarea" ||
    (field?.localName === "input" && TEXT_TYPES.has((field as HTMLInputElement).type));
  return isField && !field.matches(PASSING) ? (field as TextField) : null;
}

// A closed window keeps its document whole, only without a view.
const isShown = (node: Element) => node.isConnected && node.ownerDocument.defaultView !== null;

// The steps of a dialog also go on with Enter, so only another form says that it was sent.
const isGone = (field: TextField, { form, sent }: TypedField) =>
  !isShown(field) && (form === null || !isShown(form) || (sent && !form.matches(DIALOG)));

/** `field` is about to hold text the user typed or spoke, or just began to. */
export function noteTypedText(field: TextField, before: string | null) {
  const known = typed.get(field);
  if (known !== undefined) {
    if (known.sent && known.savesWhenLeft) known.before = before;
    known.sent = false;
    return;
  }
  for (const [other, entry] of typed) if (isGone(other, entry)) typed.delete(other);
  const form = field.closest(DIALOG) ?? field.closest("form");
  typed.set(field, { before, form, savesWhenLeft: field.matches(SAVES_WHEN_LEFT), sent: false });
}

function markSent(field: Element | null) {
  const entry = typed.get(field as TextField);
  if (entry !== undefined) entry.sent = true;
}

/** Watches what is typed into plain text fields, in every window this page draws. */
export function startTypedTextWatch(): () => void {
  const listen = (type: string, listener: (event: Event) => void) =>
    listenInAppWindows(type, listener, { capture: true });
  const stops = [
    listen("beforeinput", (event) => {
      const field = textFieldOf(event);
      if (field !== null) noteTypedText(field, field.value);
    }),
    listen("input", (event) => {
      const field = textFieldOf(event);
      if (field !== null) noteTypedText(field, null);
    }),
    listen("focusout", (event) => {
      const field = textFieldOf(event);
      if (field !== null && typed.get(field)?.savesWhenLeft) markSent(field);
    }),
    listen("keydown", (event) => {
      const { key, isComposing, keyCode } = event as KeyboardEvent;
      if (key !== "Enter" || isComposing || keyCode === 229) return;
      const field = textFieldOf(event);
      if (field?.localName === "input") markSent(field);
    }),
    listen("submit", (event) => {
      for (const field of typed.keys()) if (field.form === event.target) markSent(field);
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    typed.clear();
  };
}

/** A window that closes takes its fields along. */
export function forgetTypedText(page: Document): void {
  for (const field of typed.keys()) if (field.ownerDocument === page) typed.delete(field);
}

/**
 * Whether a text field holds something the user put there and nobody is known to have saved. One
 * rule for every form instead of a list, so it may say yes for text that is saved already.
 */
export function hasTypedText(): boolean {
  for (const [field, entry] of typed) {
    if (isGone(field, entry) || field.value.trim() === "" || field.value === entry.before) continue;
    if (field.matches(SAVED)) continue;
    // One that turned the text down goes on showing it.
    const turnedDown = field.getAttribute("aria-invalid") === "true";
    if (!entry.sent || turnedDown || !entry.savesWhenLeft) return true;
  }
  return false;
}
