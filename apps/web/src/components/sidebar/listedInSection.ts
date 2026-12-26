import type { ScopedThreadRef } from "@t3tools/contracts/environment";

type ListedInSection = (threadRef: ScopedThreadRef) => boolean;

let registered: ListedInSection | null = null;

/** The sidebar knows which threads stand in a section, since that takes a listed owner. */
export function registerListedInSection(lookup: ListedInSection): () => void {
  registered = lookup;
  return () => {
    if (registered === lookup) registered = null;
  };
}

/** Null while no sidebar is mounted. */
export function isListedInSection(threadRef: ScopedThreadRef): boolean | null {
  return registered?.(threadRef) ?? null;
}
