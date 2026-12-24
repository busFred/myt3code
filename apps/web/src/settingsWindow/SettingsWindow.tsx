import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Suspense, useState } from "react";

import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { useSettingsWindowLocation } from "./location";
import { SETTINGS_PAGE_COMPONENTS } from "./pages";
import { isSettingsPageId, SETTINGS_GROUPS, type SettingPlace } from "./registry";
import { searchSettingPlaces, settingPlaceLabel } from "./search";
import type { SettingsGroupDefinition } from "./registry/types";

const NO_SCOPE = {};
const keepScope = () => undefined;

/** The settings window: groups and pages on the left, the open page or a search on the right. */
export function SettingsWindow() {
  const gt = useGT();
  const location = useSettingsWindowLocation();
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const PageComponent = SETTINGS_PAGE_COMPONENTS[location.page];
  const place = `${location.page}/${location.screens.map(({ name, item }) => `${name}:${item ?? ""}`).join("/")}`;
  const go = (target: Parameters<typeof location.go>[0]) => {
    setQuery("");
    location.go(target);
  };
  return (
    // Parts reused from the old pages read their target here; it always means every machine.
    <SettingsScopeProvider search={NO_SCOPE} onChange={keepScope}>
      <title>{gt`Settings`}</title>
      <div className="flex h-dvh min-h-0 w-full bg-background text-foreground max-sm:flex-col">
        <nav
          aria-label={gt`Settings`}
          className="w-50 shrink-0 overflow-y-auto border-border bg-muted/35 px-2 py-2.5 max-sm:max-h-64 max-sm:w-full max-sm:border-b sm:border-e"
        >
          <Input
            type="search"
            size="sm"
            className="mb-2"
            placeholder={gt`Search settings`}
            aria-label={gt`Search settings`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || query === "") return;
              event.stopPropagation();
              setQuery("");
            }}
          />
          <SettingsNav
            current={searching ? null : location.page}
            onOpen={(page) => {
              if (isSettingsPageId(page)) go({ page });
            }}
          />
        </nav>
        <main
          key={searching ? "search" : place}
          data-settings-page-scroll
          className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both px-5.5 pt-4.5 pb-8 max-sm:px-4"
        >
          <div className="mx-auto max-w-225">
            {searching ? (
              <SearchResults
                query={query}
                onOpen={({ page, section, setting }) => {
                  if (!isSettingsPageId(page.id)) return;
                  go({
                    page: page.id,
                    screens: section.screen === undefined ? [] : [{ name: section.screen }],
                    setting: setting.id,
                  });
                }}
              />
            ) : (
              <Suspense fallback={<Spinner className="mx-auto mt-8 size-4" />}>
                <PageComponent />
              </Suspense>
            )}
          </div>
        </main>
      </div>
    </SettingsScopeProvider>
  );
}

const NAV_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-start text-sm outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-foreground/12 pointer-coarse:min-h-11";

/** A group with one page of the same name opens that page itself. */
function isSinglePage(group: SettingsGroupDefinition): boolean {
  return group.pages.length === 1 && group.pages[0]?.name === group.name;
}

function SettingsNav({
  current,
  onOpen,
}: {
  readonly current: string | null;
  readonly onOpen: (page: string) => void;
}) {
  const m = useMessages();
  const currentGroup = SETTINGS_GROUPS.find((group) =>
    group.pages.some((page) => page.id === current),
  )?.id;
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  // Going to a page by link or search opens its group again.
  const [shownGroup, setShownGroup] = useState(currentGroup);
  if (currentGroup !== undefined && currentGroup !== shownGroup) {
    setShownGroup(currentGroup);
    setToggled(new Map(toggled).set(currentGroup, true));
  }
  return (
    <ul>
      {SETTINGS_GROUPS.map((group) => {
        const single = isSinglePage(group) ? group.pages[0] : undefined;
        const open = toggled.get(group.id) ?? group.id === shownGroup;
        return (
          <li key={group.id} className="mt-0.5">
            <button
              type="button"
              className={cn(NAV_ITEM_CLASS, "font-semibold")}
              aria-current={single !== undefined && single.id === current ? "page" : undefined}
              aria-expanded={single === undefined ? open : undefined}
              onClick={() =>
                single === undefined
                  ? setToggled(new Map(toggled).set(group.id, !open))
                  : onOpen(single.id)
              }
            >
              {single === undefined ? (
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-3 shrink-0", open ? "rotate-90" : "rtl:rotate-180")}
                />
              ) : (
                <span className="w-3 shrink-0" />
              )}
              <span className="truncate">{m(group.name)}</span>
            </button>
            {single === undefined && open ? (
              <ul>
                {group.pages.map((page) => (
                  <li key={page.id}>
                    <button
                      type="button"
                      className={cn(NAV_ITEM_CLASS, "ps-6.5")}
                      aria-current={page.id === current ? "page" : undefined}
                      onClick={() => onOpen(page.id)}
                    >
                      <span className="truncate">{m(page.name)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function SearchResults({
  query,
  onOpen,
}: {
  readonly query: string;
  readonly onOpen: (place: SettingPlace) => void;
}) {
  const m = useMessages();
  const places = searchSettingPlaces(query, m);
  return (
    <>
      <h1 className="text-xl leading-6.5 font-semibold" aria-live="polite">
        <T>
          <Var>{places.length}</Var> found
        </T>
      </h1>
      {places.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          <T>Nothing matches.</T>
        </p>
      ) : (
        <ul className="mt-3">
          {places.map((place) => (
            <li key={place.setting.id}>
              <button
                type="button"
                className="block w-full cursor-pointer border-b border-border px-1.5 py-2.5 text-start outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => onOpen(place)}
              >
                <span className="block text-sm font-medium">{m(place.setting.name)}</span>
                <span className="mt-px block text-xs leading-4.25 text-muted-foreground">
                  {settingPlaceLabel(place, m)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
