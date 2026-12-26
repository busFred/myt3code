import { useAtomValue } from "@effect/atom-react";
import { ProjectIconColor } from "@t3tools/contracts/project";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { useClientSettings } from "../hooks/useSettings";
import { assignProjectColors, projectColorKey, type ProjectColors } from "../projectIdentity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./projects";

const STORAGE_KEY = "t3code:project-colors:v1";
const SavedColors = Schema.Record(Schema.String, ProjectIconColor);
const NO_COLORS: ProjectColors = {};

/** Kept on this computer, so a project's color stays when others come and go. */
const projectColorsAtom = Atom.make((get) => {
  const saved = readLocalStorageValue(STORAGE_KEY, NO_COLORS, SavedColors);
  const projects = get(environmentProjects.projectsAtom).filter(
    (project) => project.isScratch !== true,
  );
  const next = projects.length === 0 ? saved : assignProjectColors(projects, saved);
  if (next !== saved) writeLocalStorageValue(STORAGE_KEY, next, NO_COLORS, SavedColors);
  return next;
}).pipe(Atom.keepAlive, Atom.withLabel("web-project-colors"));

/** The color a project without a colored icon of its own shows; null for any other name. */
export const readProjectColor = (title: string): ProjectIconColor | null =>
  appAtomRegistry.get(projectColorsAtom)[projectColorKey(title)] ?? null;

/** As `readProjectColor`, gray when the user wants no project colors. */
export function useProjectIconColor(title: string): ProjectIconColor | null {
  const color = useAtomValue(projectColorsAtom, (colors) => colors[projectColorKey(title)]);
  const mode = useClientSettings((settings) => settings.projectColorMode);
  return mode === "none" ? "gray" : (color ?? null);
}

/** Every project's color when session rows show it, else null. */
export function useProjectRowColors(): ProjectColors | null {
  const colors = useAtomValue(projectColorsAtom);
  const mode = useClientSettings((settings) => settings.projectColorMode);
  return mode === "icon-and-row" ? colors : null;
}
