import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Suspense, useState } from "react";

import { Button } from "~/components/ui/button";

import type { SettingsWindowTarget } from "./link";
import { SETTINGS_PAGE_COMPONENTS } from "./pages";
import { isSettingsPageId, type SettingPlace, type SettingsPageId } from "./registry";
import { searchSettingPlaces, searchShortcuts, settingPlaceLabel } from "./search";
import { SettingsSearchContext } from "./searchContext";
import { ButtonControl } from "./ui/controls";

/** Whole pages render for their matching rows, so only this many do at once. */
const PAGES_AT_ONCE = 4;
const SHORTCUTS_AT_ONCE = 8;

/** The matching settings themselves, each page's under a link to it. */
export function SearchResults({
  query,
  onLeave,
  onOpen,
}: {
  readonly query: string;
  readonly onLeave: () => void;
  readonly onOpen: (target: SettingsWindowTarget) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [shown, setShown] = useState({ query, pages: PAGES_AT_ONCE });
  if (shown.query !== query) setShown({ query, pages: PAGES_AT_ONCE });
  const [rowCount, setRowCount] = useState(0);
  const [countRow] = useState(() => () => {
    setRowCount((count) => count + 1);
    return () => setRowCount((count) => count - 1);
  });
  const places = searchSettingPlaces(query, m);
  // Rows of a sub-screen are not on the page, so they show as a link to it.
  const linked = places.filter(({ section }) => section.onScreen !== undefined);
  const pages = new Map<SettingsPageId, SettingPlace[]>();
  for (const place of places) {
    if (place.section.onScreen !== undefined || !isSettingsPageId(place.page.id)) continue;
    pages.set(place.page.id, [...(pages.get(place.page.id) ?? []), place]);
  }
  const shortcuts = searchShortcuts(query, m).slice(0, SHORTCUTS_AT_ONCE);
  const found = rowCount + linked.length + shortcuts.length;
  const hiddenPages = Math.max(0, pages.size - shown.pages);
  return (
    <>
      <h1 className="text-xl leading-6.5 font-semibold" aria-live="polite">
        {found === 0 ? gt`Nothing matches.` : gt`${{ count: found }} found`}
      </h1>
      {[...pages].slice(0, shown.pages).map(([page, matches]) => (
        <PageResults
          key={page}
          page={page}
          matches={matches}
          countRow={countRow}
          onLeave={onLeave}
          onOpen={onOpen}
        />
      ))}
      {linked.map((place) => (
        <LinkedResult
          key={place.setting.id}
          name={m(place.setting.name)}
          place={settingPlaceLabel(place, m)}
          onOpen={() => {
            if (!isSettingsPageId(place.page.id)) return;
            const { screen } = place.section;
            onOpen({
              page: place.page.id,
              screens: screen === undefined ? [] : [{ name: screen }],
              setting: place.setting.id,
            });
          }}
        />
      ))}
      {shortcuts.map((shortcut) => (
        <LinkedResult
          key={shortcut.id}
          name={m(shortcut.title)}
          place={gt`Keyboard › All shortcuts`}
          onOpen={() =>
            onOpen({ page: "keyboard", screens: [{ name: "keys" }], setting: shortcut.id })
          }
        />
      ))}
      {hiddenPages > 0 ? (
        <Button
          size="sm"
          variant="outline"
          className="mt-4"
          onClick={() => setShown({ query, pages: shown.pages + PAGES_AT_ONCE })}
        >
          <T>Show more results</T>
        </Button>
      ) : null}
    </>
  );
}

/** A setting that is not on a page itself: where it is, and a way there. */
function LinkedResult({
  name,
  place,
  onOpen,
}: {
  readonly name: string;
  readonly place: string;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex items-center gap-4 border-b border-border py-2.5">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">{name}</h3>
        <p className="mt-px text-xs leading-4.25 text-muted-foreground">{place}</p>
      </div>
      <ButtonControl aria-label={name} onClick={onOpen}>
        <T>Go to</T>
      </ButtonControl>
    </div>
  );
}

function PageResults({
  page,
  matches,
  countRow,
  onLeave,
  onOpen,
}: {
  readonly page: SettingsPageId;
  readonly matches: readonly SettingPlace[];
  readonly countRow: () => () => void;
  readonly onLeave: () => void;
  readonly onOpen: (target: SettingsWindowTarget) => void;
}) {
  const m = useMessages();
  const PageComponent = SETTINGS_PAGE_COMPONENTS[page];
  const { group, page: definition } = matches[0]!;
  const search = {
    page,
    ids: new Set(matches.map(({ setting }) => setting.id)),
    leave: onLeave,
    countRow,
  };
  return (
    // A match whose row does not show now, such as one that depends on another, leaves no heading.
    <div className="mt-5 hidden has-data-[slot=setting-row]:block">
      <button
        type="button"
        className="flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
        onClick={() => onOpen({ page })}
      >
        {group.name === definition.name ? null : (
          <>
            <span className="truncate">{m(group.name)}</span>
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
          </>
        )}
        <span className="truncate">{m(definition.name)}</span>
      </button>
      <SettingsSearchContext value={search}>
        <Suspense>
          <PageComponent />
        </Suspense>
      </SettingsSearchContext>
    </div>
  );
}
