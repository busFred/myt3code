/** A path below a folder, written the way the folder's own machine writes paths. */
export function joinedPath(folder: string, path: string): string {
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return `${folder.replace(/[\\/]$/, "")}${separator}${path.replaceAll("/", separator)}`;
}
