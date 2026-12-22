import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ProjectEntry } from "@t3tools/contracts/project";
import {
  isWindowsAbsolutePath,
  isHostPath,
  isSameOrInsideProjectPath,
  isUncPath,
} from "@t3tools/shared/path";

export interface FileBreadcrumb {
  label: string;
  path: string;
  kind: "project" | "directory" | "file";
}

export interface FileBreadcrumbChild extends ProjectEntry {
  label: string;
}

export function fileBreadcrumbs(projectName: string, relativePath: string): FileBreadcrumb[] {
  const hostPath = isHostPath(relativePath);
  const windowsPath = isWindowsAbsolutePath(relativePath);
  const separator = windowsPath ? "\\" : "/";
  // `\` is a legal filename character outside Windows paths.
  // The server reads `~\` as home; the rest keeps the usual relative-path spelling.
  const homePath = relativePath.startsWith("~\\")
    ? `~/${relativePath.slice(2)}`
    : projectEntryPath(relativePath);
  const parts = homePath.split(windowsPath ? /[\\/]/ : "/").filter(Boolean);
  const root = relativePath.startsWith("\\\\") ? "\\\\" : relativePath.startsWith("/") ? "/" : "";
  return [
    ...(hostPath ? [] : [{ label: projectName, path: "", kind: "project" as const }]),
    ...parts.map((part, index) => {
      const entryPath = root + parts.slice(0, index + 1).join(separator);
      const path = hostPath ? entryPath : projectPanelPath(entryPath);
      return {
        label: part,
        // A bare drive (`C:`) means the drive's current directory; its root is `C:\`.
        // A bare `~` is not a host path; the home folder is `~/`.
        path: /^[A-Za-z]:$/.test(path) ? `${path}\\` : hostPath && path === "~" ? "~/" : path,
        kind: index === parts.length - 1 ? ("file" as const) : ("directory" as const),
      };
    }),
  ];
}

/** Use the crumb's path spelling so trailing or repeated separators still match. */
export function breadcrumbPathOf(relativePath: string): string {
  return fileBreadcrumbs("", relativePath).at(-1)?.path ?? relativePath;
}

/** UNC servers are not listable directories; their shares are. */
export function isListableHostFolder(path: string): boolean {
  return isHostPath(path) && !/^\\\\[^\\/]+$/.test(path);
}

function trailCrumbIndex(trail: string, path: string): number {
  const crumbPath = breadcrumbPathOf(path);
  return fileBreadcrumbs("", trail).findIndex((crumb) => crumb.path === crumbPath);
}

/** Retain descendant crumbs when navigating up; other navigation resets the trail to path. */
export function retainedBreadcrumbTrail(trail: string | undefined, path: string): string {
  return trail !== undefined && trailCrumbIndex(trail, path) >= 0 ? trail : path;
}

export function trailChildOf(folder: string, trail: string): string | null {
  const index = trailCrumbIndex(trail, folder);
  return index < 0 ? null : (fileBreadcrumbs("", trail)[index + 1]?.label ?? null);
}

export function joinHostPath(folder: string, relativePath: string): string {
  const separator = isWindowsAbsolutePath(folder) ? "\\" : "/";
  const root = separator === "/" ? folder : folder.replaceAll("/", separator);
  const base = root.endsWith(separator) ? root : `${root}${separator}`;
  return base + relativePath.split("/").join(separator);
}

/** Spells a `~/` path from the machine's home folder, when its server names one. */
export function expandHostHomePath(path: string, homeDirectory: string | undefined): string {
  return homeDirectory && /^~[\\/]/.test(path) ? joinHostPath(homeDirectory, path.slice(2)) : path;
}

/** Reads a typed folder path, collapsing `.` and `..`; null when it is not a full path. */
export function resolveHostFolder(input: string, homeDirectory?: string): string | null {
  const trimmed = input.trim();
  const path = expandHostHomePath(trimmed === "~" ? "~/" : trimmed, homeDirectory);
  if (!isHostPath(path)) return null;
  const parts = fileBreadcrumbs("", path).map((crumb) => crumb.label);
  const isUnc = isUncPath(path);
  const rootLength = isUnc ? 2 : isWindowsAbsolutePath(path) || path.startsWith("~") ? 1 : 0;
  const kept: string[] = [];
  for (const [index, part] of parts.entries()) {
    if (index >= rootLength && part === ".") continue;
    if (index >= rootLength && part === "..") {
      if (kept.length > rootLength) kept.pop();
    } else kept.push(part);
  }
  const root = isUnc ? "\\\\" : path.startsWith("/") ? "/" : "";
  const separator = isWindowsAbsolutePath(path) ? "\\" : "/";
  const folder = root + kept.join(separator);
  return breadcrumbPathOf(folder === "~" ? "~/" : folder);
}

/** The folder above, or null at the top of a drive, share or filesystem. */
export function hostFolderParent(folder: string): string | null {
  const crumbs = fileBreadcrumbs("", folder);
  if (crumbs.length === 0) return null;
  const parent = crumbs.at(-2)?.path ?? (folder.startsWith("/") ? "/" : null);
  return parent !== null && isListableHostFolder(parent) ? parent : null;
}

export function abbreviateHomePath(path: string, homeDirectory: string | undefined): string {
  const home = homeDirectory?.replace(/[\\/]+$/, "");
  if (!home || !isSameOrInsideProjectPath(home, path)) return path;
  return `~${path.slice(home.length)}`;
}

export function fileBreadcrumbChildren(
  entries: readonly ProjectEntry[],
  directoryPath: string,
): FileBreadcrumbChild[] {
  let collator: Intl.Collator | undefined;
  const prefix = directoryPath ? `${directoryPath}/` : "";
  return entries
    .flatMap((entry) => {
      if (!entry.path.startsWith(prefix)) return [];
      const label = entry.path.slice(prefix.length);
      if (!label || label.includes("/")) return [];
      return [{ ...entry, label }];
    })
    .toSorted((left, right) => {
      if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
      collator ??= new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return collator.compare(left.label, right.label);
    });
}

export function fileBreadcrumbParent(directoryPath: string): string | null {
  if (!directoryPath) return null;
  const separatorIndex = directoryPath.lastIndexOf("/");
  return separatorIndex === -1 ? "" : directoryPath.slice(0, separatorIndex);
}
