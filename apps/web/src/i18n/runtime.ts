import { setLocale } from "gt-react";

import { DEFAULT_LOCALE, type resolveWebLocaleSelection } from "./locales";

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    console.warn("Could not load language", selection.catalogLocale, error);
  }
  if (requested !== selection) return;
  applyFormatting(selection.formattingLocale);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

export function startI18n(): void {
  // Fork: the UI is English only, whatever the saved `language` setting or system language says.
  requested = { catalogLocale: DEFAULT_LOCALE, formattingLocale: undefined };
  pending = activate(requested);
}

export async function whenLocaleReady(): Promise<void> {
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
