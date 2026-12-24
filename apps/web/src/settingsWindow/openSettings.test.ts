import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { installSettingsNavigation } from "./openSettings";

function appAt(path: string) {
  const root = createRootRoute();
  const paths = [
    "/",
    "/archive",
    "/settings/voice",
    "/settings/archived",
    "/settings/projects",
    "/projects/$projectKey",
    "/settings-window/$page",
  ];
  const router = createRouter({
    routeTree: root.addChildren(
      paths.map((route) => createRoute({ getParentRoute: () => root, path: route })),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const openSettingsWindow = vi.fn(() => Promise.resolve());
  vi.stubGlobal("window", { desktopBridge: { openSettingsWindow }, scrollTo: () => {} });
  installSettingsNavigation(router);
  return {
    router,
    openSettingsWindow,
    [Symbol.dispose]: () => void vi.unstubAllGlobals(),
  };
}

const VOICE = "/settings-window/link?from=%2Fsettings%2Fvoice%23voice-raw-audio";

describe("installSettingsNavigation", () => {
  it("opens settings in their window and leaves the app where it is", async () => {
    using app = appAt("/");
    await app.router.load();
    await app.router.navigate({ to: "/settings/voice", hash: "voice-raw-audio" });
    await app.router.navigate({ href: "/settings/voice#voice-raw-audio" });
    expect(app.openSettingsWindow.mock.calls).toEqual([[VOICE], [VOICE]]);
    expect(app.router.state.location.pathname).toBe("/");
  });

  it("opens a project's settings without leaving the chat", async () => {
    using app = appAt("/");
    await app.router.load();
    await app.router.navigate({ to: "/projects/$projectKey", params: { projectKey: "a/b c" } });
    const [[path]] = app.openSettingsWindow.mock.calls as unknown as [[string]];
    const from = new URL(path, "http://app").searchParams.get("from") ?? "";
    expect(new URL(from, "http://app").searchParams.get("project")).toBe("a/b c");
    expect(app.router.state.location.pathname).toBe("/");
  });

  it("keeps the archive in the app", async () => {
    using app = appAt("/");
    await app.router.load();
    await app.router.navigate({ to: "/settings/archived" });
    expect(app.openSettingsWindow).not.toHaveBeenCalled();
    expect(app.router.state.location.pathname).toBe("/archive");
  });

  it("moves a page that was loaded at an old address, with the setting it names", async () => {
    using app = appAt("/settings/voice");
    await app.router.load();
    await app.router.navigate({ href: VOICE });
    expect(app.openSettingsWindow).not.toHaveBeenCalled();
    expect(app.router.state.location.href).toContain("voice-raw-audio");
  });
});
