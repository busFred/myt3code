import { listenInAppWindows } from "./lib/appWindows";

type TextField = HTMLInputElement | HTMLTextAreaElement;

interface TypedField {
  /** Its text before the user's first change; null when only the change itself was seen. */
  readonly before: string | null;
  /** Keeps a field that left the page, such as an earlier step, in mind while its form is there. */
  readonly form: Element | null;
}

const TEXT_TYPES = new Set(["text", "url", "email", "tel", "password", "number", "date", "time"]);
// Searching and addresses pass by, and the hidden fields only catch keys for a terminal or a page.
const PASSING = "[role=searchbox], [data-passing-text], .sr-only, .xterm-helper-textarea";
const FORM = "[role=dialog], [role=alertdialog], form";

const typed = new Map<TextField, TypedField>();

const isTextarea = (node: unknown): node is HTMLTextAreaElement =>
  (node as Element | undefined)?.localName === "textarea";

function textFieldOf(event: Event): TextField | null {
  // The page also draws other windows, whose elements are of another window's classes.
  const field = event.composedPath()[0] as Element | undefined;
  const isField =
    isTextarea(field) ||
    (field?.localName === "input" && TEXT_TYPES.has((field as HTMLInputElement).type));
  return isField && !field.matches(PASSING) ? (field as TextField) : null;
}

// A closed window keeps its document whole, only without a view.
const isShown = (node: Element) => node.isConnected && node.ownerDocument.defaultView !== null;

const isGone = (field: TextField, { form }: TypedField) =>
  !isShown(field) && (form === null || !isShown(form));

function remember(field: TextField, before: string | null) {
  if (typed.has(field)) return;
  for (const [other, entry] of typed) if (isGone(other, entry)) typed.delete(other);
  typed.set(field, { before, form: field.closest(FORM) });
}

/** Watches what is typed into plain text fields, in every window this page draws. */
export function startTypedTextWatch(): () => void {
  const stops = [
    listenInAppWindows(
      "beforeinput",
      (event) => {
        const field = textFieldOf(event);
        if (field !== null) remember(field, field.value);
      },
      { capture: true },
    ),
    listenInAppWindows(
      "input",
      (event) => {
        const field = textFieldOf(event);
        if (field !== null) remember(field, null);
      },
      { capture: true },
    ),
  ];
  return () => {
    for (const stop of stops) stop();
    typed.clear();
  };
}

/**
 * Whether a text field holds something the user put there and nobody is known to have saved. One
 * rule for every form instead of a list, so it may say yes for text that is saved already.
 */
export function hasTypedText(documents: ReadonlyArray<Document>): boolean {
  for (const [field, entry] of typed) {
    if (!isGone(field, entry) && field.value !== (entry.before ?? "")) return true;
  }
  // Dictation and buttons fill a field without typing, which only its text shows.
  return documents.some((page) =>
    Array.from(page.querySelectorAll("textarea")).some(
      (field) =>
        field.value.trim() !== "" &&
        !field.readOnly &&
        !field.disabled &&
        !field.matches(PASSING) &&
        field.checkVisibility({ visibilityProperty: true }),
    ),
  );
}
