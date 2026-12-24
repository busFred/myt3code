import { createContext, type ReactNode, use } from "react";

import {
  type SettingsPresenter,
  SettingsPresenterContext,
} from "~/components/settings/settingsPresenter";

import { type SettingId, settingPlace } from "./registry";
import { Row } from "./ui/Row";
import { Section } from "./ui/Section";

interface PanelRowsFilter {
  readonly ids: readonly string[];
  readonly keepHelp: readonly string[];
  readonly bare: boolean;
}

const FilterContext = createContext<PanelRowsFilter | null>(null);

const PRESENTER: SettingsPresenter = {
  Row({ id, title, description, status, reset, control, children }) {
    const filter = use(FilterContext);
    if (filter === null) {
      return (
        <Row
          anchor={id}
          name={title}
          help={
            description || status ? (
              <>
                {description}
                {description && status ? <br /> : null}
                {status}
              </>
            ) : undefined
          }
          badge={reset}
          control={control}
        >
          {children}
        </Row>
      );
    }
    if (id === undefined || !filter.ids.includes(id)) return null;
    const listed = settingPlace(id)?.setting.id === id;
    const help = !listed || filter.keepHelp.includes(id) ? description : undefined;
    return (
      <Row
        {...(listed ? { id: id as SettingId } : { anchor: id, name: title })}
        {...(help ? { help } : {})}
        control={control}
        note={status ? <span className="text-muted-foreground">{status}</span> : null}
      >
        {filter.bare ? null : children}
      </Row>
    );
  },
  Section({ title, description, action, children }) {
    if (use(FilterContext) !== null) return children;
    return (
      <Section title={title ?? ""} action={action}>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        {children}
      </Section>
    );
  },
};

/** Draws a panel from `components/settings` in the settings window's look, for a sub-screen. */
export function Panel({ children }: { readonly children: ReactNode }) {
  return <SettingsPresenterContext value={PRESENTER}>{children}</SettingsPresenterContext>;
}

/**
 * Only these rows of such a panel, in the panel's order, with the names and help lines of the
 * registry. `keepHelp` names rows whose own line changes with their state; `bare` leaves out what
 * the panel draws below a row, such as a preview.
 */
export function PanelRows({
  ids,
  keepHelp = [],
  bare = false,
  children,
}: {
  readonly ids: readonly string[];
  readonly keepHelp?: readonly string[];
  readonly bare?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <FilterContext value={{ ids, keepHelp, bare }}>
      <Panel>{children}</Panel>
    </FilterContext>
  );
}
