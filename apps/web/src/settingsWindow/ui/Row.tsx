import { T, useMessages } from "gt-react";
import { type ReactNode, use, useId } from "react";

import { cn } from "~/lib/utils";

import { type SettingId, settingDefinition, settingFitsThisComputer } from "../registry";
import type { SettingDefinition } from "../registry/types";
import { RowLabelContext } from "./rowLabel";
import { useSettingsSearch } from "../searchContext";
import { SectionOfOneMachine } from "./sectionMachine";
import { useSettingTarget } from "./settingTarget";

interface RowProps {
  /** Takes the name, help and indent from the registry. Rows made from data pass `name`. */
  readonly id?: SettingId;
  readonly name?: ReactNode;
  /** One short line, always visible. Overrides the registry's line. */
  readonly help?: ReactNode;
  readonly control?: ReactNode;
  readonly indent?: boolean;
  /** The ⋯ button, in its own narrow column. */
  readonly more?: ReactNode;
  /** The line under the row, such as "Different for comsipp and pgx". */
  readonly note?: ReactNode;
  /** Puts a tall control, such as a text box or a list, below the name at full width. */
  readonly wide?: boolean;
  /** Another id links may name the row by, for a row the registry does not list. */
  readonly anchor?: string | undefined;
  /** Beside the name, such as a reset button. */
  readonly badge?: ReactNode;
  /** Full-width content below the row, such as a preview or a list. */
  readonly children?: ReactNode;
}

/** One setting: its name, a line of help, and its control on the right. */
export function Row({ id, ...props }: RowProps) {
  const setting = id === undefined ? undefined : settingDefinition(id);
  const search = useSettingsSearch();
  if (setting !== undefined && !settingFitsThisComputer(setting)) return null;
  if (search && (id === undefined || !search.ids.has(id))) return null;
  return <VisibleRow {...props} setting={setting} />;
}

function VisibleRow({
  setting,
  name,
  help,
  control,
  indent: ownIndent,
  more,
  note,
  wide = false,
  anchor,
  badge,
  children,
}: Omit<RowProps, "id"> & { readonly setting: SettingDefinition | undefined }) {
  const indent = ownIndent ?? setting?.indent === true;
  const m = useMessages();
  const nameId = useId();
  const helpId = useId();
  const targetRef = useSettingTarget(setting, anchor);
  const countRow = useSettingsSearch()?.countRow;
  const ofOneMachine = use(SectionOfOneMachine);
  const shownHelp = help ?? (setting?.help === undefined ? undefined : m(setting.help));
  return (
    <div
      ref={countRow ?? targetRef}
      id={setting?.id ?? anchor}
      tabIndex={-1}
      data-slot="setting-row"
      className={cn(
        "@container/settings-row flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2.5 outline-none",
        indent && "ps-6",
      )}
    >
      <div className="min-w-0 flex-1 basis-40">
        <div className="flex flex-wrap items-center gap-x-2">
          <h3 id={nameId} className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
            {name ?? (setting === undefined ? null : m(setting.name))}
          </h3>
          {setting?.differs === "never" && !ofOneMachine ? (
            <span className="rounded-sm border border-border px-1.5 text-2xs leading-4 whitespace-nowrap text-muted-foreground">
              <T>this computer only</T>
            </span>
          ) : null}
          {badge}
        </div>
        {shownHelp ? (
          <p id={helpId} className="mt-px text-xs leading-4.25 text-muted-foreground">
            {shownHelp}
          </p>
        ) : null}
      </div>
      <RowLabelContext value={{ nameId, helpId: shownHelp ? helpId : undefined }}>
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            wide ? "order-1 basis-full" : "max-w-[55%] justify-end max-sm:max-w-full",
          )}
        >
          {control}
        </div>
        <div className="flex w-6.5 shrink-0 justify-center">{more}</div>
      </RowLabelContext>
      {note ? <div className="order-2 basis-full text-xs">{note}</div> : null}
      {children ? <div className="order-3 min-w-0 basis-full">{children}</div> : null}
    </div>
  );
}
