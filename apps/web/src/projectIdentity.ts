import { groupIconColor, PROJECT_ICON_COLORS } from "./projectIconColors";
import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";
import { projectMonogram } from "@t3tools/shared/projectMonogram";

export interface ProjectIdentity {
  readonly monogram: string;
  readonly color: ProjectIconColor;
}

function normalizeProjectName(projectName: string): string {
  return projectName.normalize("NFKC").trim();
}

function projectColor(projectName: string): ProjectIconColor {
  const seed = normalizeProjectName(projectName).toLocaleLowerCase("en-US") || "project";
  let index = 0;
  for (const glyph of seed) {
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

/** The color of the first project with a colored icon, else the one derived from the first's name. */
export function projectAccentColor(
  projects: readonly [
    { readonly title: string; readonly projectIcon?: ProjectIconOverride | null | undefined },
    ...ReadonlyArray<{ readonly projectIcon?: ProjectIconOverride | null | undefined }>,
  ],
): ProjectIconColor {
  for (const project of projects) {
    const color = groupIconColor(project.projectIcon ?? undefined);
    if (color) return color;
  }
  return deriveProjectIdentity(projects[0].title).color;
}
