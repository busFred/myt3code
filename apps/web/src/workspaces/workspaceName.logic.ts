/**
 * The name field of the workspace dialog. `typed` is null until the user changes the field; after
 * that it shows what they typed, also nothing, and the suggestion only stands behind it.
 */
export const workspaceNameField = (typed: string | null, suggested: string) => ({
  value: typed ?? suggested,
  placeholder: suggested,
  saved: typed?.trim() || suggested,
});
