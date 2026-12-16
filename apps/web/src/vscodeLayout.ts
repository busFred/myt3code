import { use } from "react";

let loaded: typeof import("./components/VscodeLayout") | undefined;

export function loadedVscodeLayout() {
  return loaded;
}

let layout: Promise<typeof import("./components/VscodeLayout")> | undefined;

export function loadVscodeLayout() {
  return (layout ??= import("./components/VscodeLayout").then((module) => {
    loaded = module;
    return module;
  }));
}

export function useVscodeLayout(enabled: boolean) {
  return enabled ? (loaded ?? use(loadVscodeLayout())) : null;
}

let paneHost: Promise<typeof import("./components/ChatPaneHost")> | undefined;
export function loadPaneHost() {
  return (paneHost ??= import("./components/ChatPaneHost"));
}
