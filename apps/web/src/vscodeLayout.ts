import { useSyncExternalStore } from "react";

type VscodeModules = {
  readonly layout: typeof import("./components/VscodeLayout");
  readonly paneHost: typeof import("./components/ChatPaneHost");
};

let loaded: VscodeModules | undefined;
let loading: Promise<VscodeModules> | undefined;
let failed = false;
const listeners = new Set<() => void>();

export function loadedVscodeLayout() {
  return loaded?.layout;
}

// Rendering never waits on these chunks: the native layout shows until they arrive, so a layout
// switch or a synced setting cannot blank the app, and a failed chunk is retried next time.
export function loadVscodeLayout() {
  failed = false;
  loading ??= Promise.all([
    import("./components/VscodeLayout"),
    import("./components/ChatPaneHost"),
  ]).then(
    ([layout, paneHost]) => {
      loaded = { layout, paneHost };
      for (const listener of listeners) listener();
      return loaded;
    },
    (error: unknown) => {
      loading = undefined;
      failed = true;
      throw error;
    },
  );
  return loading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getLoaded() {
  return loaded;
}

function useVscodeModules(enabled: boolean) {
  const modules = useSyncExternalStore(subscribe, getLoaded, getLoaded);
  // Starting the shared download is idempotent; the store re-renders once it lands. After a
  // failure only a navigation or a setting change retries, so renders cannot loop on it.
  if (enabled && !modules && !failed) void loadVscodeLayout().catch(() => undefined);
  return enabled ? (modules ?? null) : null;
}

export function useVscodeLayout(enabled: boolean) {
  return useVscodeModules(enabled)?.layout ?? null;
}

export function usePaneHost(enabled: boolean) {
  return useVscodeModules(enabled)?.paneHost ?? null;
}
