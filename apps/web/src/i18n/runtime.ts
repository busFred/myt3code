import { setLocale } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

let ready = Promise.resolve();

/** Fork: the UI is English only, whatever the saved `language` setting or system language says. */
export function startI18n(): void {
  ready = setLocale(DEFAULT_LOCALE);
}

export function whenLocaleReady(): Promise<void> {
  return ready;
}

/** The formatting locale never changes, so there is nothing to subscribe to. */
export function subscribeI18n(_listener: () => void): () => void {
  return () => {};
}

/** Undefined formats dates and numbers with the host's regional locale. */
export function getFormattingLocale(): string | undefined {
  return undefined;
}
