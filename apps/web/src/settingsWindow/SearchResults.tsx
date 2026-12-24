import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, Suspense, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { SettingsWindowTarget } from "./link";
import { SETTINGS_PAGE_COMPONENTS } from "./pages";
import { isSettingsPageId, settingPlace, type SettingPlace, type SettingsPageId } from "./registry";
import { searchSettingPlaces, searchShortcuts } from "./search";
import { SettingsSearchContext } from "./searchContext";
import { ButtonControl } from "./ui/controls";

/** Whole pages render for their matching rows, so only this many do at once. */
const PAGES_AT_ONCE = 4;
const SHORTCUTS_AT_ONCE = 8;
const ALL_SHORTCUTS = { page: "keyboard", screens: [{ name: "keys" }] } as const;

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
  const linked = new Map<SettingsPageId, SettingPlace[]>();
  const pages = new Map<SettingsPageId, SettingPlace[]>();
  let linkedCount = 0;
  for (const place of places) {
    if (!isSettingsPageId(place.page.id)) continue;
    const onScreen = place.section.onScreen !== undefined;
    const groups = onScreen ? linked : pages;
    if (onScreen) linkedCount += 1;
    groups.set(place.page.id, [...(groups.get(place.page.id) ?? []), place]);
  }
  const shortcuts = searchShortcuts(query, m).slice(0, SHORTCUTS_AT_ONCE);
  const found = rowCount + linkedCount + shortcuts.length;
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
      {[...linked].map(([page, matches]) => (
        <ResultGroup key={page} place={matches[0]!} onOpen={() => onOpen({ page })}>
          {matches.map((place) => (
            <LinkedResult
              key={place.setting.id}
              name={m(place.setting.name)}
              place={[place.section.onScreen ?? "", place.section.name]
                .map((part) => m(part))
                .filter(Boolean)
                .join(" › ")}
              onOpen={() => {
                const { screen } = place.section;
                onOpen({
                  page,
                  screens: screen === undefined ? [] : [{ name: screen }],
                  setting: place.setting.id,
                });
              }}
            />
          ))}
        </ResultGroup>
      ))}
      {shortcuts.length > 0 ? (
        <ResultGroup place={settingPlace("keybindings")!} onOpen={() => onOpen(ALL_SHORTCUTS)}>
          {shortcuts.map((shortcut) => (
            <LinkedResult
              key={shortcut.id}
              name={m(shortcut.title)}
              place={gt`All shortcuts`}
              onOpen={() => onOpen({ ...ALL_SHORTCUTS, setting: shortcut.id })}
            />
          ))}
        </ResultGroup>
      ) : null}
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
      {/* The narrow column rows keep for their ⋯ button. */}
      <span className="w-6.5 shrink-0" />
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
  const PageComponent = SETTINGS_PAGE_COMPONENTS[page];
  const search = {
    page,
    ids: new Set(matches.map(({ setting }) => setting.id)),
    leave: onLeave,
    countRow,
  };
  return (
    <ResultGroup place={matches[0]!} onOpen={() => onOpen({ page })} ifRows>
      <SettingsSearchContext value={search}>
        <Suspense>
          <PageComponent />
        </Suspense>
      </SettingsSearchContext>
    </ResultGroup>
  );
}

/** Results of one page, under a link to it. */
function ResultGroup({
  place: { group, page },
  onOpen,
  ifRows = false,
  children,
}: {
  readonly place: SettingPlace;
  readonly onOpen: () => void;
  /** A match whose row does not show now, such as one that depends on another, leaves no heading. */
  readonly ifRows?: boolean;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  return (
    <div className={cn("mt-5", ifRows && "hidden has-data-[slot=setting-row]:block")}>
      <button
        type="button"
        className="flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
        onClick={onOpen}
      >
        {group.name === page.name ? null : (
          <>
            <span className="truncate">{m(group.name)}</span>
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
          </>
        )}
        <span className="truncate">{m(page.name)}</span>
      </button>
      {children}
    </div>
  );
}
