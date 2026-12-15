import { ChevronRightIcon } from "lucide-react";
import { Fragment, useEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useMessages } from "gt-react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { SETTINGS_NAV_LABELS, type SettingsPath } from "./settingsSearch";

type Section = { target: HTMLElement; title: string };
const SECTION_MARKER = "[data-settings-tree-section]";
const LABEL_MARKER = "[data-settings-tree-label]";
const PAGE_MARKER = "[data-settings-page-scroll]";
const TREE_MARKERS = `${SECTION_MARKER}, ${LABEL_MARKER}, ${PAGE_MARKER}`;

function changesSettingsHeadings(record: MutationRecord): boolean {
  return (
    record.type === "attributes" ||
    (record.target instanceof Element && record.target.closest(LABEL_MARKER) !== null) ||
    [...record.addedNodes, ...record.removedNodes].some(
      (node) =>
        node instanceof Element &&
        (node.matches(TREE_MARKERS) || node.querySelector(TREE_MARKERS) !== null),
    )
  );
}

export function SettingsEditorTree({
  activePath,
  displayedPath,
  paths,
  pane,
  searching,
  select,
  preload,
  label,
}: {
  activePath: string;
  displayedPath: string;
  paths: readonly SettingsPath[];
  pane: RefObject<HTMLDivElement | null>;
  searching: boolean;
  select: (path: SettingsPath) => void;
  preload: (path: SettingsPath) => void;
  label: string;
}) {
  const m = useMessages();
  const [snapshot, setSnapshot] = useState<{ path: string; sections: Section[] }>();
  const [activeSection, setActiveSection] = useState<HTMLElement>();
  const [collapsedPath, setCollapsedPath] = useState<string>();
  const [focusedItem, setFocusedItem] = useState<string>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the committed panel's headings and scroll position
  useEffect(() => {
    const panel = pane.current;
    if (!panel || searching) return;
    let disposed = false;
    let stopResize: (() => void) | undefined;
    let intersection: IntersectionObserver | undefined;
    let root: HTMLElement | null = null;
    let sections: Section[] = [];

    function trackScroll() {
      intersection?.disconnect();
      if (!root || sections.length === 0) return;
      const scrollRoot = root;
      const band = Math.min(40, Math.floor(scrollRoot.clientHeight / 4));
      intersection = new IntersectionObserver(
        ([entry]) => {
          const line = entry?.rootBounds?.bottom;
          if (line === undefined) return;
          setActiveSection(
            sections.findLast(
              ({ target }) =>
                target.getClientRects().length > 0 && target.getBoundingClientRect().top <= line,
            )?.target,
          );
        },
        {
          root: scrollRoot,
          rootMargin: `-${band}px 0px -${Math.max(0, scrollRoot.clientHeight - band - 2)}px 0px`,
        },
      );
      for (const { target } of sections) intersection.observe(target);
    }

    function readSections() {
      if (disposed) return;
      const nextRoot = panel?.querySelector<HTMLElement>(PAGE_MARKER) ?? null;
      const titles = new Map<Element, string>();
      const next = Array.from(
        nextRoot?.querySelectorAll<HTMLElement>(SECTION_MARKER) ?? [],
      ).flatMap((target) => {
        const label = target.querySelector(LABEL_MARKER)?.textContent?.trim();
        if (!label) return [];
        const parent = target.parentElement?.closest(SECTION_MARKER);
        const prefix = parent ? titles.get(parent) : undefined;
        const title = prefix ? `${prefix} › ${label}` : label;
        titles.set(target, title);
        return [{ target, title }];
      });
      if (root !== nextRoot) {
        stopResize?.();
        root = nextRoot;
        stopResize = root ? observeResize(root, trackScroll) : undefined;
      } else if (
        next.length === sections.length &&
        next.every(({ target, title }, index) => {
          const previous = sections[index];
          return previous?.target === target && previous.title === title;
        })
      ) {
        return;
      }
      sections = next;
      setSnapshot({ path: activePath, sections });
      trackScroll();
    }

    const mutations = new MutationObserver((records) => {
      if (records.some(changesSettingsHeadings)) readSections();
    });
    mutations.observe(panel, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-settings-tree-section",
        "data-settings-tree-label",
        "data-settings-page-scroll",
      ],
    });
    queueMicrotask(readSections);
    return () => {
      disposed = true;
      mutations.disconnect();
      stopResize?.();
      intersection?.disconnect();
    };
  }, [activePath, pane, searching]);

  const sections = !searching && snapshot?.path === activePath ? snapshot.sections : [];
  const expanded = sections.length > 0 && collapsedPath !== activePath;
  const activeSectionIndex = expanded
    ? sections.findIndex(({ target }) => target === activeSection)
    : -1;
  const defaultFocus = paths.find((path) => path === activePath) ?? paths[0];
  const tabStop =
    paths.some((path) => path === focusedItem) ||
    (expanded && sections.some((_, index) => focusedItem === `${activePath}:${index}`))
      ? focusedItem
      : defaultFocus;

  function activateCategory(path: SettingsPath) {
    setCollapsedPath(undefined);
    if (path !== displayedPath || searching) {
      select(path);
    } else {
      pane.current?.querySelector(PAGE_MARKER)?.scrollTo({ top: 0 });
      setActiveSection(undefined);
    }
  }

  function jumpToSection(target: HTMLElement) {
    const closedTriggers: HTMLElement[] = [];
    for (
      let section: Element | null = target;
      section;
      section = section.parentElement?.closest(SECTION_MARKER) ?? null
    ) {
      const label: Element | null = section.querySelector(LABEL_MARKER);
      if (label?.closest(SECTION_MARKER) !== section) continue;
      const trigger = label.closest<HTMLElement>(
        '[data-slot="collapsible-trigger"][aria-expanded="false"]',
      );
      if (trigger) closedTriggers.unshift(trigger);
    }
    if (closedTriggers.length > 0) {
      flushSync(() => {
        for (const trigger of closedTriggers) trigger.click();
      });
    }
    target.scrollIntoView({ block: "start" });
    setActiveSection(target);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const row = event.target;
    if (
      !(row instanceof HTMLElement) ||
      !row.matches("[data-settings-section]") ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const path = paths.find((candidate) => candidate === row.dataset.settingsSection);
    const category = path ?? defaultFocus;
    if (!searching && event.key === "ArrowRight" && path) {
      event.preventDefault();
      if (path === activePath) {
        if (expanded && row.nextElementSibling instanceof HTMLElement)
          row.nextElementSibling.focus();
        else setCollapsedPath(undefined);
      } else {
        activateCategory(path);
      }
    } else if (!searching && event.key === "ArrowLeft" && category) {
      event.preventDefault();
      if (path === activePath) setCollapsedPath(path);
      else if (!path) {
        event.currentTarget
          .querySelector<HTMLElement>(`[data-settings-section="${category}"]`)
          ?.focus();
      }
    } else {
      handleSettingsSectionKeyDown(event);
    }
  }

  const rowClass =
    "flex h-[22px] w-full items-center gap-1 pe-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-selected:bg-accent";

  return (
    <div role="tree" aria-label={label} onKeyDown={handleKeyDown}>
      {paths.map((path, categoryIndex) => {
        const current = path === activePath;
        const hasChildren = !searching && (!current || sections.length > 0);
        const showChildren = current && expanded;
        return (
          <Fragment key={path}>
            <button
              type="button"
              role="treeitem"
              aria-level={1}
              aria-posinset={categoryIndex + 1}
              aria-setsize={paths.length}
              data-settings-section={path}
              tabIndex={tabStop === path ? 0 : -1}
              aria-expanded={hasChildren ? showChildren : undefined}
              aria-selected={current && activeSectionIndex < 0}
              className={cn(rowClass, "ps-2")}
              onFocus={() => {
                setFocusedItem(path);
                preload(path);
              }}
              onPointerEnter={() => preload(path)}
              onClick={(event) => {
                if (
                  current &&
                  event.target instanceof Element &&
                  event.target.closest("[data-settings-disclosure]")
                ) {
                  setCollapsedPath(showChildren ? path : undefined);
                } else {
                  activateCategory(path);
                }
              }}
            >
              {hasChildren ? (
                <ChevronRightIcon
                  aria-hidden
                  data-settings-disclosure
                  className={cn("size-3.5 shrink-0", showChildren && "rotate-90")}
                />
              ) : (
                <span className="w-3.5 shrink-0" />
              )}
              <span className="truncate">{m(SETTINGS_NAV_LABELS[path])}</span>
            </button>
            {showChildren
              ? sections.map(({ target, title }, index) => {
                  const key = `${path}:${index}`;
                  return (
                    <button
                      type="button"
                      role="treeitem"
                      key={target.id || key}
                      aria-level={2}
                      aria-posinset={index + 1}
                      aria-setsize={sections.length}
                      data-settings-section={key}
                      tabIndex={tabStop === key ? 0 : -1}
                      aria-selected={activeSectionIndex === index}
                      className={cn(rowClass, "ps-4")}
                      onClick={() => jumpToSection(target)}
                      onFocus={() => setFocusedItem(key)}
                    >
                      <span className="w-3.5 shrink-0" />
                      <span className="truncate">{title}</span>
                    </button>
                  );
                })
              : null}
          </Fragment>
        );
      })}
    </div>
  );
}
