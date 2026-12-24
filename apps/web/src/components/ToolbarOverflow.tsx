import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import {
  Fragment,
  createContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { fitToolbar, type ToolbarFit } from "./toolbarOverflow.logic";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/** Set inside a toolbar's overflow menu, where an action draws itself as a menu row. */
export const ToolbarMenuContext = createContext<{
  readonly close: () => void;
  /** For a row whose click closes the menu: runs once the menu has gone and its button has focus. */
  readonly afterClose: (run: () => void) => void;
} | null>(null);

export interface ToolbarItem {
  readonly id: string;
  readonly content?: ReactNode;
  /** For an item that another component fills through a portal. */
  readonly slotRef?: Ref<HTMLDivElement>;
  /** Its rows in the menu. Without this the item draws its own under `ToolbarMenuContext`. */
  readonly menu?: ReactNode;
  /** Gives way once nothing more can leave. Other items keep their size. */
  readonly shrinks?: boolean;
  /** Stands close to the item before it, as one group with it. */
  readonly attached?: boolean;
  /** Always in the menu. It stays mounted and hidden in the row, so its shortcut keeps working. */
  readonly menuOnly?: boolean;
}

/** One action's row in the menu. */
export function ToolbarMenuRow({
  label,
  icon,
  ...props
}: Omit<ComponentProps<typeof MenuItem>, "children"> & { label: string; icon: ReactNode }) {
  return (
    <MenuItem {...props}>
      {icon}
      <MenuItemLabel>{label}</MenuItemLabel>
    </MenuItem>
  );
}

const ALL_FIT: ToolbarFit = { overflowing: [], tight: false };
/** Until the menu button has been drawn and measured once. */
const MENU_BUTTON_WIDTH = 28;

const pixels = (value: string) => Number.parseFloat(value) || 0;

/**
 * The width the row can give its toolbar: what its other children leave, where one that grows
 * (a title or a path) counts with its flex basis or its minimum width.
 */
function availableWidth(toolbar: HTMLElement, row: HTMLElement): number {
  const rowStyle = getComputedStyle(row);
  const gap = pixels(rowStyle.columnGap);
  let available = row.clientWidth - pixels(rowStyle.paddingLeft) - pixels(rowStyle.paddingRight);
  for (const child of row.children) {
    if (child === toolbar || !(child instanceof HTMLElement)) continue;
    const style = getComputedStyle(child);
    if (style.display === "none" || style.position === "absolute") continue;
    available -=
      gap +
      (pixels(style.flexGrow) > 0
        ? Math.max(pixels(style.minWidth), pixels(style.flexBasis))
        : child.offsetWidth);
  }
  return available;
}

/**
 * The buttons at the end of a header row. The ones that do not fit move into one menu, in
 * `leaveOrder`; the others stay. It measures when the row or a button changes size, never per
 * frame.
 */
export function ToolbarOverflow({
  items,
  leaveOrder,
  density = "default",
  menuEnd,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "ref"> & {
  items: readonly ToolbarItem[];
  leaveOrder: readonly string[];
  density?: "default" | "compact";
  /** What the menu always ends with. With it, or with a menu-only item, the menu button stays. */
  menuEnd?: ReactNode;
}) {
  const gt = useGT();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const widthsRef = useRef(new Map<string, number>());
  const menuWidthRef = useRef(MENU_BUTTON_WIDTH);
  const [fit, setFit] = useState(ALL_FIT);
  const [menuOpen, setMenuOpen] = useState(false);
  const [afterClose, setAfterClose] = useState<{ readonly run: () => void } | null>(null);
  const menuOnlyItems = items.filter((item) => item.menuOnly);
  const menuAlwaysShown = menuEnd != null || menuOnlyItems.length > 0;
  const itemKey = items.flatMap((item) => (item.menuOnly ? [] : [item.id])).join("\n");
  const orderKey = leaveOrder.join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar's DOM through a ResizeObserver, before the frame paints
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    const row = toolbar?.parentElement;
    if (!toolbar || !row) return;
    const elements = [...toolbar.querySelectorAll<HTMLElement>(":scope > [data-toolbar-item]")];
    const measure = () => {
      if (row.clientWidth === 0) return;
      const available = availableWidth(toolbar, row);
      const widths = widthsRef.current;
      for (const element of elements) {
        const id = element.dataset.toolbarItem!;
        // An item in the menu keeps the width it had; one that was squeezed keeps its full width.
        if (element.dataset.overflowing === "true") {
          if (element.childElementCount === 0) widths.set(id, 0);
          continue;
        }
        const width = element.getBoundingClientRect().width;
        widths.set(
          id,
          // A 1px box is a conditional item that shows nothing.
          width <= 1
            ? 0
            : toolbar.dataset.tight === "true"
              ? Math.max(width, widths.get(id) ?? 0)
              : width,
        );
      }
      const menuButton = toolbar.querySelector<HTMLElement>(":scope > [data-toolbar-menu]");
      if (menuButton) menuWidthRef.current = menuButton.getBoundingClientRect().width;
      const next = fitToolbar({
        available,
        gap: pixels(getComputedStyle(toolbar).columnGap),
        menuWidth: menuWidthRef.current,
        items: itemKey.split("\n").map((id) => ({ id, width: widths.get(id) ?? 0 })),
        leaveOrder: orderKey.split("\n"),
        menuAlwaysShown,
      });
      setFit((current) =>
        current.tight === next.tight &&
        current.overflowing.join("\n") === next.overflowing.join("\n")
          ? current
          : next,
      );
    };
    measure();
    const siblings = [...row.children].filter((child) => child !== toolbar);
    const stopSizes = observeResize([row, ...siblings, ...elements], measure);
    // An item in the menu has no size to watch when it empties.
    const contents = new MutationObserver(measure);
    for (const element of elements) contents.observe(element, { childList: true });
    return () => {
      stopSizes();
      contents.disconnect();
    };
  }, [itemKey, menuAlwaysShown, orderKey]);

  const overflowing = new Set(fit.overflowing);
  const menuItems = items.filter((item) => overflowing.has(item.id));
  const showsMenu = menuAlwaysShown || menuItems.length > 0;
  if (menuOpen && !showsMenu) setMenuOpen(false);
  const shrinks = fit.tight && items.some((item) => item.shrinks);
  const gapClass = density === "compact" ? "gap-1" : "gap-2";
  const menu = {
    close: () => setMenuOpen(false),
    afterClose: (run: () => void) => setAfterClose({ run }),
  };
  return (
    <div
      {...props}
      ref={toolbarRef}
      data-toolbar-overflow=""
      data-tight={fit.tight}
      className={cn("flex min-w-0 items-center", gapClass, !shrinks && "shrink-0", className)}
    >
      {items.map((item) => (
        <div
          key={item.id}
          ref={item.slotRef}
          data-toolbar-item={item.id}
          data-overflowing={item.menuOnly === true || overflowing.has(item.id)}
          // Hidden, not removed: shortcuts press these buttons, and their state survives a resize.
          className={cn(
            "flex items-center empty:hidden",
            gapClass,
            item.attached && "-ms-1.5",
            (item.menuOnly || overflowing.has(item.id)) && "hidden",
            fit.tight && item.shrinks ? "min-w-0" : "shrink-0",
          )}
        >
          {item.content}
        </div>
      ))}
      {showsMenu ? (
        <div data-toolbar-menu="" className="flex shrink-0 items-center">
          <Menu
            open={menuOpen}
            onOpenChange={(open) => {
              if (open) setAfterClose(null);
              setMenuOpen(open);
            }}
          >
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size={density === "compact" ? "icon-xs" : "icon-sm"}
                      aria-label={gt`More actions`}
                    />
                  }
                />
              }
              label={gt`More actions`}
              disabled={menuOpen}
            >
              <EllipsisIcon />
            </SharedTooltipTrigger>
            <MenuPopup
              align="end"
              {...(afterClose
                ? {
                    // Asked as the menu unmounts; it moves the focus in the next microtask.
                    finalFocus: () => {
                      queueMicrotask(() => queueMicrotask(afterClose.run));
                      return true;
                    },
                  }
                : {})}
            >
              <ToolbarMenuContext value={menu}>
                {menuItems.map((item) => (
                  <Fragment key={item.id}>{item.menu ?? item.content}</Fragment>
                ))}
                {menuAlwaysShown && menuItems.length > 0 ? <MenuSeparator /> : null}
                {menuOnlyItems.map((item) => (
                  <Fragment key={item.id}>{item.menu ?? item.content}</Fragment>
                ))}
                {menuEnd}
              </ToolbarMenuContext>
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </div>
  );
}
