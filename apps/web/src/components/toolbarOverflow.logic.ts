export interface ToolbarItemSize {
  readonly id: string;
  readonly width: number;
}

export interface ToolbarFit {
  /** Items that leave the toolbar for its menu. */
  readonly overflowing: readonly string[];
  /** Whether the items that stay still need more than the toolbar has. */
  readonly tight: boolean;
}

/** Drops items in `leaveOrder`, one at a time, until the rest and the menu button fit. */
export function fitToolbar(input: {
  readonly available: number;
  readonly gap: number;
  readonly menuWidth: number;
  readonly items: readonly ToolbarItemSize[];
  readonly leaveOrder: readonly string[];
  /** The menu button is there even when every item fits. */
  readonly menuAlwaysShown?: boolean;
}): ToolbarFit {
  const widths = new Map(
    input.items.flatMap(({ id, width }) => (width > 0 ? [[id, width] as const] : [])),
  );
  const needed = (extra: number) =>
    [...widths.values()].reduce((total, width) => total + width + input.gap, extra) - input.gap;
  // Subpixel widths add up to slightly more than the box they came from.
  const fits = (extra: number) => needed(extra) <= input.available + 0.5;
  const overflowing: string[] = [];
  const withMenu = input.menuWidth + input.gap;
  if (fits(input.menuAlwaysShown ? withMenu : 0)) return { overflowing, tight: false };
  for (const id of input.leaveOrder) {
    if (!widths.delete(id)) continue;
    overflowing.push(id);
    if (fits(withMenu)) return { overflowing, tight: false };
  }
  return { overflowing, tight: true };
}
