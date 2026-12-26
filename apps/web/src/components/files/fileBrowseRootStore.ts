import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

interface FileBrowseRootStore {
  readonly rootByThreadKey: Readonly<Record<string, string>>;
}

const useFileBrowseRootStore = create<FileBrowseRootStore>()(() => ({ rootByThreadKey: {} }));

/** The host folder a thread's file list shows, or null while it shows the project. */
export function useFileBrowseRoot(threadRef: ScopedThreadRef): string | null {
  return useFileBrowseRootStore(
    (state) => state.rootByThreadKey[scopedThreadKey(threadRef)] ?? null,
  );
}

export function setFileBrowseRoot(threadRef: ScopedThreadRef, root: string | null): void {
  const key = scopedThreadKey(threadRef);
  useFileBrowseRootStore.setState((state) => {
    const { [key]: _previous, ...rest } = state.rootByThreadKey;
    return { rootByThreadKey: root === null ? rest : { ...rest, [key]: root } };
  });
}
