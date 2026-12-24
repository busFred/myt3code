import { createContext, use } from "react";

import type { SettingsPageId } from "./registry";

/**
 * Set around a page that shows in the search results: its rows show only for `ids`, and its
 * headings, lists and sub-screens stay out.
 */
export interface SettingsSearch {
  readonly page: SettingsPageId;
  readonly ids: ReadonlySet<string>;
  /** Clears the search, before going to a place from its results. */
  readonly leave: () => void;
  /** Reports a row that shows; the returned function takes it back. */
  readonly countRow: () => () => void;
}

export const SettingsSearchContext = createContext<SettingsSearch | null>(null);

export const useSettingsSearch = () => use(SettingsSearchContext);
