import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts/project";
import { projectMonogram } from "@t3tools/shared/projectMonogram";
import { PROJECT_ICON_COLORS, groupIconColor } from "./projectIconColors";

export interface ProjectIdentity {
  readonly monogram: string;
  readonly color: ProjectIconColor;
}

/** Each project's color by `projectColorKey`. */
export type ProjectColors = Readonly<Record<string, ProjectIconColor>>;

const COLORS = PROJECT_ICON_COLORS.map(({ value }) => value).filter((value) => value !== "gray");

export function projectColorKey(projectName: string): string {
  return projectName.normalize("NFKC").trim().toLocaleLowerCase("en-US") || "project";
}

/** The color of the name alone, which the phone app shows too. */
function projectColor(projectName: string): ProjectIconColor {
  let index = 0;
  for (const glyph of projectColorKey(projectName)) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % PROJECT_ICON_COLORS.length;
  }
  return PROJECT_ICON_COLORS[index]?.value ?? "blue";
}

export function deriveProjectIdentity(projectName: string): ProjectIdentity {
  return {
    monogram: projectMonogram(projectName),
    color: projectColor(projectName),
  };
}

interface ColoredProject {
  readonly title: string;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}

/** The free color least like the ones in use; the palette is a circle of hues. */
function freeColor(used: ReadonlySet<ProjectIconColor>): ProjectIconColor | undefined {
  const usedIndexes = COLORS.flatMap((color, index) => (used.has(color) ? [index] : []));
  const distance = (index: number) =>
    Math.min(
      ...usedIndexes.map((other) => {
        const steps = Math.abs(index - other);
        return Math.min(steps, COLORS.length - steps);
      }),
    );
  return COLORS.map((color, index) => ({ color, distance: distance(index) }))
    .filter(({ color }) => !used.has(color))
    .toSorted((a, b) => b.distance - a.distance)[0]?.color;
}

/**
 * Gives each project a color no other has until every color is used. A project keeps the color it
 * has in `saved`, also while its machine is away, unless the user gave that color to another one.
 * Returns `saved` itself when nothing changed.
 */
export function assignProjectColors(
  projects: ReadonlyArray<ColoredProject & { readonly createdAt: string }>,
  saved: ProjectColors,
): ProjectColors {
  const chosen = new Map<string, ProjectIconColor>();
  const titles = new Map<string, string>();
  for (const project of projects.toSorted(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.title.localeCompare(b.title),
  )) {
    const key = projectColorKey(project.title);
    titles.set(key, titles.get(key) ?? project.title);
    const color = groupIconColor(project.projectIcon ?? undefined);
    if (color && !chosen.has(key)) chosen.set(key, color);
  }

  const next = new Map(chosen);
  const used = new Set(chosen.values());
  // Colors shared after all were used stay shared, as long as none is free.
  const counts = new Map<ProjectIconColor, number>();
  const take = (key: string, color: ProjectIconColor) => {
    next.set(key, color);
    used.add(color);
    counts.set(color, (counts.get(color) ?? 0) + 1);
  };
  const waiting: string[] = [];
  for (const key of titles.keys()) {
    if (chosen.has(key)) continue;
    const color = saved[key];
    if (color && !used.has(color)) take(key, color);
    else waiting.push(key);
  }
  const away = Object.entries(saved).filter(([key, color]) => !titles.has(key) && !used.has(color));
  const usedOrAway = new Set([...used, ...away.map(([, color]) => color)]);
  for (const key of waiting) {
    const own = projectColor(titles.get(key)!);
    const color =
      (own !== "gray" && !usedOrAway.has(own) ? own : undefined) ??
      freeColor(usedOrAway) ??
      freeColor(used) ??
      saved[key] ??
      COLORS.toSorted((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))[0]!;
    take(key, color);
    usedOrAway.add(color);
  }
  for (const [key, color] of away) if (!used.has(color)) next.set(key, color);

  const entries = [...next];
  return entries.length === Object.keys(saved).length &&
    entries.every(([key, color]) => saved[key] === color)
    ? saved
    : Object.fromEntries(entries);
}

/** The color of the first project with a colored icon, else the one the first project was given. */
export function projectAccentColor(
  projects: readonly [ColoredProject, ...ReadonlyArray<Omit<ColoredProject, "title">>],
  colors: ProjectColors,
): ProjectIconColor {
  for (const project of projects) {
    const color = groupIconColor(project.projectIcon ?? undefined);
    if (color) return color;
  }
  const { title } = projects[0];
  return colors[projectColorKey(title)] ?? projectColor(title);
}
