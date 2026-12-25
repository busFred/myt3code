import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";

import { APP_BASE_NAME } from "../branding";
import { ChatPaneTitleBar, ChatPaneTitleBarSlot } from "../components/ChatPaneTitleBar";
import ThreadSidebar from "../components/Sidebar";
import type { SidebarRouteReveal } from "../components/sidebar/routeReveal";
import { SidebarShortcutsSlot } from "../components/sidebar/SidebarSessionShortcuts";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
} from "../components/threadSidebarWidth";
import { Sidebar, SidebarProvider, SidebarRail, useSidebar } from "../components/ui/sidebar";
import { useClientSettings } from "../hooks/useSettings";
import { WindowThreadContext } from "../hooks/useThreadRouteTarget";
import { useViewportSize } from "../hooks/useViewportSize";
import { useOwnerWindow } from "../lib/ownerWindow";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { registerCommands } from "../shortcuts/dispatcher";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useWorkspace } from "./data";
import type { WorkspaceId } from "./types";

/** The keys that act on a window's list, which the main window's shell has for its own. */
function SidebarToggleKey() {
  const view = useOwnerWindow();
  const { toggleSidebar } = useSidebar();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hears this window's own sidebar shortcut
  useEffect(
    () =>
      registerCommands(
        {
          "sidebar.toggle": (event) => {
            event.preventDefault();
            if (!event.repeat) toggleSidebar();
          },
        },
        { view },
      ),
    [toggleSidebar, view],
  );
  return null;
}

/** A workspace's own window: the main window's title bar and session list around its groups. */
export function WorkspaceFrame({
  workspaceId,
  named,
  target,
  children,
}: {
  readonly workspaceId: WorkspaceId;
  /** Whether the native window may show its name. */
  readonly named: boolean;
  /** The thread the window is on, which its list marks. */
  readonly target: ThreadRouteTarget | null;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { width: viewWidth } = useViewportSize();
  const workspace = useWorkspace(workspaceId);
  const interfaceFontSize = useClientSettings((settings) => settings.fontSizeInterface);
  const [titleBarSlot, setTitleBarSlot] = useState<HTMLDivElement | null>(null);
  const [shortcutsSlot, setShortcutsSlot] = useState<HTMLDivElement | null>(null);
  const [routeReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const [width, setWidth] = useState(() => resolveInitialThreadSidebarWidth(null));
  const minWidth = resolveThreadSidebarMinimumWidth(0, interfaceFontSize);
  const maxWidth = resolveThreadSidebarMaximumWidth(viewWidth, minWidth);
  const title =
    workspace === null || !named ? APP_BASE_NAME : `${workspace.name} – ${APP_BASE_NAME}`;
  return (
    <SidebarProvider
      className="h-dvh! min-h-0! flex-col"
      storageKey={`t3code:workspace-sidebar-open:${workspaceId}`}
      style={
        {
          "--sidebar-width": `${clampThreadSidebarWidth(width, minWidth, maxWidth)}px`,
        } as CSSProperties
      }
    >
      <title>{title}</title>
      <SidebarToggleKey />
      <ChatPaneTitleBar
        controlsRef={setTitleBarSlot}
        shortcutsRef={setShortcutsSlot}
        settingsOpen={false}
        title={title}
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-(--app-chrome-background)">
        <SidebarShortcutsSlot value={shortcutsSlot}>
          <WindowThreadContext value={{ target }}>
            <Sidebar
              side="left"
              collapsible="offcanvas"
              className="top-[calc(var(--workspace-topbar-height)+var(--workspace-controls-top))] h-auto"
              data-app-sidebar=""
              {...workspaceAreaProps("sidebar", 0, gt`Threads`)}
              role="navigation"
              aria-label={gt`Threads`}
              resizable={{
                collapseOnResize: true,
                maxWidth,
                minWidth,
                shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
                  nextWidth <= currentWidth ||
                  wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
                onResize: setWidth,
              }}
            >
              <ThreadSidebar routeReveal={routeReveal} />
              <SidebarRail />
            </Sidebar>
          </WindowThreadContext>
        </SidebarShortcutsSlot>
        <ChatPaneTitleBarSlot value={titleBarSlot}>
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
        </ChatPaneTitleBarSlot>
      </div>
    </SidebarProvider>
  );
}
