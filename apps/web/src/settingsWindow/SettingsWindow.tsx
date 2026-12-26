import { useDebouncedValue } from "@tanstack/react-pacer";
import { Navigate, useLocation, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Suspense, useEffect, useState } from "react";

import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { useNavigateToMainApp } from "~/components/sidebar/mainAppLocation";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { isElectron } from "~/env";
import { cn, isMacPlatform } from "~/lib/utils";

import { CloseWindowDialog } from "./CloseWindowDialog";
import { SETTINGS_WINDOW_PATH, settingsWindowLink } from "./link";
import { EverywhereScope } from "./everywhere/EverywhereScope";
import { useSettingsWindowLocation } from "./location";
import { MineNotice } from "./machines/MineNotice";
import { resolveOldSettingsLink } from "./oldLinks";
import { followLinks } from "./followLinks";
import { isSettingsWindowPage, onSettingsGo, settingsHaveOwnWindow } from "./openSettings";
import { preloadSettingsPage, SETTINGS_PAGE_COMPONENTS } from "./pages";
import { isSettingsPageId, SETTINGS_GROUPS, type SettingsPageId } from "./registry";
import { SearchResults } from "./SearchResults";
import type { SettingsGroupDefinition } from "./registry/types";

const NO_SCOPE = {};
const keepScope = () => undefined;
/** Pages whose file box takes the whole window, not the reading width of the others. */
const FILL_PAGES: ReadonlySet<string> = new Set(["agents-skills", "agents-instructions"]);

/** The settings window: groups and pages on the left, the open page or a search on the right. */
export function SettingsWindow() {
  const { from } = useSearch({ strict: false });
  const isLink = useLocation({ select: ({ pathname }) => /\/link\/?$/.test(pathname) });
  if (isLink) {
    return <Navigate {...settingsWindowLink(resolveOldSettingsLink(from ?? ""))} replace />;
  }
  return <SettingsWindowContent />;
}

function SettingsWindowContent() {
  const gt = useGT();
  useWindowKeysAndLinks();
  const location = useSettingsWindowLocation();
  const [query, setQuery] = useState("");
  const [searchedQuery] = useDebouncedValue(query, { wait: 150 });
  const searching = query.trim() !== "" && searchedQuery.trim() !== "";
  const PageComponent = SETTINGS_PAGE_COMPONENTS[location.page];
  const place = `${location.page}/${location.screens.map(({ name, item }) => `${name}:${item ?? ""}`).join("/")}`;
  // Their sub screens are ordinary forms.
  const fills = !searching && location.screens.length === 0 && FILL_PAGES.has(location.page);
  const go = (target: Parameters<typeof location.go>[0]) => {
    setQuery("");
    location.go(target);
  };
  return (
    // Parts reused from the old pages read their target here; it always means every machine.
    <SettingsScopeProvider search={NO_SCOPE} onChange={keepScope}>
      <EverywhereScope>
        <title>{gt`Settings`}</title>
        <div className="flex h-dvh min-h-0 w-full flex-col bg-background text-foreground">
          {isElectron && settingsHaveOwnWindow() ? <TitleBar /> : null}
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            <nav
              aria-label={gt`Settings`}
              className="w-52 shrink-0 select-none overflow-y-auto border-border bg-muted/35 px-2 py-2.5 max-sm:max-h-64 max-sm:w-full max-sm:border-b sm:border-e"
            >
              {settingsHaveOwnWindow() ? null : <BackToApp />}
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
              <div className={fills ? "sm:flex sm:min-h-full sm:flex-col" : "mx-auto max-w-225"}>
                {searching ? (
                  <SearchResults query={searchedQuery} onLeave={() => setQuery("")} onOpen={go} />
                ) : (
                  <>
                    {/* That page has a row of its own for it. */}
                    {location.page === "machines-list" ? null : <MineNotice />}
                    <Suspense fallback={<Spinner className="mx-auto mt-8 size-4" />}>
                      <PageComponent />
                      <PlaceShown />
                    </Suspense>
                  </>
                )}
              </div>
            </main>
          </div>
        </div>
        <CloseWindowDialog />
      </EverywhereScope>
    </SettingsScopeProvider>
  );
}

function pageOfHref(href: string): SettingsPageId | null {
  const { pathname, searchParams } = new URL(href, window.location.origin);
  const page = pathname.slice(SETTINGS_WINDOW_PATH.length + 1);
  if (page === "link") return resolveOldSettingsLink(searchParams.get("from") ?? "").page;
  return isSettingsPageId(page) ? page : null;
}

let shownHref: string | null = null;

/** Beside the page, so it runs once the page's code is there and its rows are drawn. */
function PlaceShown() {
  const href = useLocation({ select: (location) => location.href });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop app shows a prepared window only then
  useEffect(() => {
    shownHref = href;
    void window.desktopBridge?.ownPageReady?.();
  }, [href]);
  return null;
}

/** Ctrl/Cmd+W closes the window, and links in other windows arrive here. */
function useWindowKeysAndLinks() {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keys, and places other windows ask for over IPC or an event
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
      if (!modifier || event.altKey || event.shiftKey || event.key.toLowerCase() !== "w") return;
      if (event.defaultPrevented || !settingsHaveOwnWindow()) return;
      // A field that records a shortcut takes these keys too.
      if (event.target instanceof Element && event.target.closest("[data-keybinding-capture]")) {
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      // `window.close()` would skip the desktop app's question about unsaved edits.
      if (window.desktopBridge?.closeSettingsWindow)
        void window.desktopBridge.closeSettingsWindow();
      else window.close();
    };
    window.addEventListener("keydown", onKeyDown);
    const stop = followLinks({
      history: router.history,
      onLink: onSettingsGo,
      load: async (href) => {
        const page = pageOfHref(href);
        if (page !== null) await preloadSettingsPage(page);
      },
      open: (href) => {
        // A click would have left the field, which is when it saves.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        void router.navigate({ href }).then(() => {
          // Asked for the place it shows already, so no `PlaceShown` runs.
          if (router.state.location.href === shownHref) void window.desktopBridge?.ownPageReady?.();
        });
      },
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stop();
    };
  }, [router]);
}

/** The desktop window's title bar; the system draws its buttons over it. */
function TitleBar() {
  return (
    <header
      className={cn(
        "drag-region flex shrink-0 items-center border-b border-border bg-muted/70 text-sm font-semibold",
        isMacPlatform(navigator.platform)
          ? "h-13 ps-(--desktop-window-controls-inset)"
          : "h-[max(2.25rem,var(--native-titlebar-height,0px))] ps-3",
      )}
    >
      <T>Settings</T>
    </header>
  );
}

/** Where settings had to open in the app's own tab, the way back. */
function BackToApp() {
  const router = useRouter();
  const navigateToMainApp = useNavigateToMainApp();
  return (
    <button
      type="button"
      className={cn(NAV_ITEM_CLASS, "mb-1.5 text-primary")}
      onClick={() => {
        // Loaded on its own, this page did not start what the app needs.
        if (isSettingsWindowPage()) window.location.assign(router.options.basepath ?? "/");
        else void navigateToMainApp();
      }}
    >
      <ChevronLeftIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
      <T>Back to T3 Code</T>
    </button>
  );
}

const NAV_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-start text-sm outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-foreground/12 forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-solid forced-colors:aria-[current=page]:-outline-offset-2 pointer-coarse:min-h-11";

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
