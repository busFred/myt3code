import type { Msg } from "gt-react";

import type { SettingsSearchItemId } from "../../components/settings/settingsSearch";

type Text = string | Msg;

export interface SettingDefinition {
  /** Today's id from `settingsSearch.ts` where the setting has one, so its links keep working. */
  readonly id: string;
  readonly name: Text;
  readonly help?: Text;
  /**
   * What may get its own value through the ⋯ button: a project or a machine, a machine, or a
   * computer. "never" is a value of this computer only. Left out for actions and lists.
   */
  readonly differs?: "project" | "machine" | "computer" | "never";
  /** Depends on the row above it. */
  readonly indent?: true;
  /** Hidden elsewhere, in the window and in search. */
  readonly only?: "mac" | "windows" | "desktop";
  /** Other ids from `settingsSearch.ts` this row took over. */
  readonly replaces?: readonly SettingsSearchItemId[];
  /** More words to find it by; those of today's ids count already. */
  readonly keywords?: readonly Text[];
}

export interface SettingsSectionDefinition {
  readonly id: string;
  /** Empty when the section has no heading. */
  readonly name: Text;
  /** Set when its rows are on a sub-screen that needs a pick first, such as "A machine". */
  readonly onScreen?: Text;
  /** The sub-screen that shows its rows, when it opens without a pick. */
  readonly screen?: string;
  /** Set when its page shows a list or files here, not a row, so search has only a link to show. */
  readonly list?: true;
  readonly settings: readonly SettingDefinition[];
}

export interface SettingsPageDefinition {
  readonly id: string;
  readonly name: Text;
  readonly sections: readonly SettingsSectionDefinition[];
}

export interface SettingsGroupDefinition {
  readonly id: string;
  readonly name: Text;
  readonly pages: readonly SettingsPageDefinition[];
}
