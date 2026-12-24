import { createContext, type ReactNode, use } from "react";

import {
  type SettingsPresenter,
  SettingsPresenterContext,
} from "~/components/settings/settingsPresenter";

import { type SettingId, settingPlace } from "./registry";
import { useSettingsSearch } from "./searchContext";
import { Row } from "./ui/Row";
import { Section } from "./ui/Section";

interface PanelRowsFilter {
  readonly ids: readonly string[];
  readonly keepHelp: readonly string[];
  readonly keepName: readonly string[];
  readonly before: Readonly<Record<string, ReactNode>>;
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
    const row = (
      <Row
        {...(listed ? { id: id as SettingId } : { anchor: id, name: title })}
        {...(help ? { help } : {})}
        {...(filter.keepName.includes(id) ? { name: title } : {})}
        control={control}
        note={status ? <span className="text-muted-foreground">{status}</span> : null}
      >
        {filter.bare ? null : children}
      </Row>
    );
    return filter.before[id] ? (
      <>
        {filter.before[id]}
        {row}
      </>
    ) : (
      row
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

const UNTITLED_PRESENTER: SettingsPresenter = {
  Row: PRESENTER.Row,
  Section: ({ children }) => <Section>{children}</Section>,
};

/**
 * Draws a panel from `components/settings` in the settings window's look, for a sub-screen.
 * `untitled` leaves out section headings that would repeat the screen's own title.
 */
export function Panel({
  untitled = false,
  children,
}: {
  readonly untitled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <SettingsPresenterContext value={untitled ? UNTITLED_PRESENTER : PRESENTER}>
      {children}
    </SettingsPresenterContext>
  );
}

const CONTENT_PRESENTER: SettingsPresenter = {
  Row({ id, description, reset, control, children }) {
    const filter = use(FilterContext);
    if (filter !== null && (id === undefined || !filter.ids.includes(id))) return null;
    return (
      <div className="mt-3">
        <div className="flex items-start gap-2 text-xs text-muted-foreground">
          <p className="flex-1">{description}</p>
          {reset}
          {control}
        </div>
        {children}
      </div>
    );
  },
  Section: ({ children }) => children,
};

const NO_IDS: readonly string[] = [];

/** One row of a panel on a sub-screen of its own, whose title names the setting already. */
export function PanelContent({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <FilterContext
      value={{ ids: [id], keepHelp: NO_IDS, keepName: NO_IDS, before: {}, bare: false }}
    >
      <SettingsPresenterContext value={CONTENT_PRESENTER}>{children}</SettingsPresenterContext>
    </FilterContext>
  );
}

/**
 * Only these rows of such a panel, in the panel's order, with the names and help lines of the
 * registry. `keepHelp` and `keepName` name rows whose own text changes with their state; `before`
 * puts something above a row; `bare` leaves out what
 * the panel draws below a row, such as a preview.
 */
export function PanelRows({
  ids,
  keepHelp = [],
  keepName = [],
  before = {},
  bare = false,
  children,
}: {
  readonly ids: readonly string[];
  readonly keepHelp?: readonly string[];
  readonly keepName?: readonly string[];
  readonly before?: Readonly<Record<string, ReactNode>>;
  readonly bare?: boolean;
  readonly children: ReactNode;
}) {
  const search = useSettingsSearch();
  // Some panels load data, so one with nothing to show stays out of the results.
  if (search && !ids.some((id) => search.ids.has(id))) return null;
  return (
    <FilterContext value={{ ids, keepHelp, keepName, before, bare }}>
      <Panel>{children}</Panel>
    </FilterContext>
  );
}
