import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { type SettingsSectionId, settingsSectionDefinition } from "../registry";
import { useSettingsSearch } from "../searchContext";
import { SectionOfOneMachine } from "./sectionMachine";

/**
 * Rows under one heading. The heading comes from the registry by `id`; `title` is for a section
 * whose heading depends on what it shows.
 */
export function Section({
  id,
  title,
  action,
  ofOneMachine = false,
  children,
}: {
  readonly id?: SettingsSectionId;
  readonly title?: ReactNode;
  /** Beside the heading, such as the machine the rows are about. */
  readonly action?: ReactNode;
  /** The heading or page already names one machine, so rows do not repeat "this computer only". */
  readonly ofOneMachine?: boolean;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const searching = useSettingsSearch() !== null;
  const heading = title ?? (id === undefined ? "" : m(settingsSectionDefinition(id).name));
  return (
    <section
      className={cn(
        "has-[>[data-slot=section-rows]:empty]:hidden",
        // In search results a section without a matching row has nothing to show.
        searching && "hidden has-data-[slot=setting-row]:block",
      )}
    >
      {heading === "" && !action ? (
        <div className="h-3" />
      ) : (
        <SectionHeading action={action}>{heading}</SectionHeading>
      )}
      <div data-slot="section-rows">
        <SectionOfOneMachine value={ofOneMachine}>{children}</SectionOfOneMachine>
      </div>
    </section>
  );
}

export function SectionHeading({
  action,
  children,
}: {
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="mt-5 mb-0.5 flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-semibold text-muted-foreground">{children}</h2>
      {action}
    </div>
  );
}
