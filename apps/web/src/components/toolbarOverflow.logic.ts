export interface ToolbarItemSize {
  readonly id: string;
  readonly width: number;
}

/** The items that leave for the menu: in `leaveOrder`, until the rest and the menu button fit. */
export function fitToolbar(input: {
  readonly available: number;
  readonly gap: number;
  readonly menuWidth: number;
  readonly items: readonly ToolbarItemSize[];
  readonly leaveOrder: readonly string[];
  /** The menu button is there even when every item fits. */
  readonly menuAlwaysShown?: boolean;
}): readonly string[] {
  const widths = new Map(
    input.items.flatMap(({ id, width }) => (width > 0 ? [[id, width] as const] : [])),
  );
  const needed = (extra: number) =>
    [...widths.values()].reduce((total, width) => total + width + input.gap, extra) - input.gap;
  // Subpixel widths add up to slightly more than the box they came from.
  const fits = (extra: number) => needed(extra) <= input.available + 0.5;
  const overflowing: string[] = [];
  const withMenu = input.menuWidth + input.gap;
  if (fits(input.menuAlwaysShown ? withMenu : 0)) return overflowing;
  for (const id of input.leaveOrder) {
    if (!widths.delete(id)) continue;
    overflowing.push(id);
    if (fits(withMenu)) return overflowing;
  }
  return overflowing;
}
