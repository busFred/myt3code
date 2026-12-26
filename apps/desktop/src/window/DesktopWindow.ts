import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import type { DesktopSnapShotEvent, ThreadPopoutBounds } from "@t3tools/contracts/ipc";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopClerk from "../app/DesktopClerk.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import { writeClipboardPng } from "../electron/ElectronClipboard.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { getDesktopOrigin, getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  CLIENT_SETTINGS_SAVED_CHANNEL,
  MENU_ACTION_CHANNEL,
  QUIT_SHORTCUT_CHANNEL,
  SNAP_SHOT_EVENT_CHANNEL,
  SYSTEM_RESUME_CHANNEL,
  TRACKPAD_SCROLL_BEGIN_CHANNEL,
  TRACKPAD_SCROLL_END_CHANNEL,
  WINDOW_FULLSCREEN_STATE_CHANNEL,
  WINDOW_HIDDEN_STATE_CHANNEL,
  THREAD_POPOUT_BOUNDS_CHANNEL,
} from "../ipc/channels.ts";
import {
  PASSKEY_BRIDGE_ARGUMENT,
  PRIMARY_PASTE_DISABLED_ARGUMENT,
} from "../preview/GuestProtocol.ts";
import { trackHostComposition } from "../preview/GuestInput.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as WslImagePaste from "./WslImagePaste.ts";
import { makeAltMenuTap } from "./AltMenuTap.ts";
import { linuxTrayHostAvailable } from "./LinuxTrayHost.ts";
import { watchMacKeyHold } from "./MacKeyHold.ts";
import { makeQuitShortcutHandler } from "./QuitHold.ts";
import { copyContextMenuImage } from "./ContextMenuImage.ts";
import { installMainWindowRemoteRequestHeaderPolicy } from "./RemoteRequestHeaders.ts";
import { resolveSpellCheckerLanguages } from "./SpellCheckerLanguages.ts";
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import { renderHtml } from "../DesktopHtml.ts";
import connectingTemplate from "./connecting.html?raw";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import {
  closeDecision,
  closeDialogChoices,
  type CloseDialogChoice,
} from "../backend/DesktopServiceDecision.ts";
import { settledWindowBounds } from "./settledWindowBounds.ts";
import { makeAppPageWindow, onFullscreenChange } from "./AppPageWindow.ts";
import { fittedLimitsBounds, LIMITS_WINDOW_PATH, LIMITS_WINDOW_SIZE } from "./LimitsWindow.ts";
import {
  makeSettingsWindow,
  SETTINGS_WINDOW_MIN_SIZE,
  SETTINGS_WINDOW_SIZE,
} from "./SettingsWindow.ts";
import { canPrepareWindows } from "./preparedWindows.ts";

const LOW_TITLEBAR_HEIGHT = 40;
/** The title bar the settings and limits pages draw themselves, in apps/web/src. */
const PAGE_WINDOW_TITLEBAR_HEIGHT = 36;
/** By then the app has started, and its servers have answered. */
const PREPARE_AFTER_START_MS = 20_000;
/** After closing one, the next may be asked for soon. */
const PREPARE_AFTER_CLOSE_MS = 250;

type EditMenuEntry = "cut" | "copy" | "paste" | "selectAll";

/**
 * A page in the built-in browser keeps the whole menu. The app's own windows offer only what fits
 * the spot, since "Select All" outside a field takes the text of the whole window.
 */
function editMenuEntries(
  params: Electron.ContextMenuParams,
  isBrowserContents: boolean,
): ReadonlyArray<EditMenuEntry> {
  if (isBrowserContents || params.isEditable) return ["cut", "copy", "paste", "selectAll"];
  // Chromium reports the selection of the frame, also for a click far away from it.
  const { x, y, width, height } = params.selectionRect;
  const onSelection =
    params.selectionText.trim() !== "" &&
    params.x >= x &&
    params.x <= x + width &&
    params.y >= y &&
    params.y <= y + height;
  return onSelection ? ["copy"] : [];
}

class ContextMenuImageCopyError extends Schema.TaggedError<ContextMenuImageCopyError>()(
  "ContextMenuImageCopyError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not copy the context-menu image.";
  }
}
// Match --workspace-topbar-height in apps/web/src/index.css; native macOS buttons stay 14 points at any zoom.
const WORKSPACE_TOPBAR_HEIGHT = 52;
const MACOS_WINDOW_BUTTON_RADIUS = 7;

function parseMailtoAddress(rawUrl: string): Option.Option<string> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return Option.none();
  }
  if (url.protocol !== "mailto:" || url.pathname === "") return Option.none();
  try {
    return Option.some(decodeURIComponent(url.pathname));
  } catch {
    return Option.some(url.pathname);
  }
}

function syncMacosWindowButtons(window: Electron.BrowserWindow): void {
  if (window.isDestroyed() || window.isFullScreen()) return;
  window.setWindowButtonPosition({
    x: 16,
    y: Math.round(
      (WORKSPACE_TOPBAR_HEIGHT * window.webContents.getZoomFactor()) / 2 -
        MACOS_WINDOW_BUTTON_RADIUS,
    ),
  });
}

const TITLEBAR_COLOR = "#01000000"; // #00000000 does not work correctly on Linux
const TITLEBAR_LIGHT_SYMBOL_COLOR = "#1f2937";
const TITLEBAR_DARK_SYMBOL_COLOR = "#f8fafc";
const MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS = 500;
// Wide enough for the right panel to sit beside the chat instead of opening as a sheet.
const THREAD_POPOUT_SIZE = { width: 1080, height: 800 } as const;
const DEVELOPMENT_LOAD_RETRY_DELAYS_MS = [100, 250, 500, 1_000, 2_000] as const;
const RENDERER_RECOVERY_RELOAD_DELAY_MS = 500;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;
const RENDERER_RECOVERY_WINDOW_MS = 60_000;
const DEVELOPMENT_RETRYABLE_LOAD_ERROR_CODES = new Set([-2, -7, -9, -102, -105, -106, -118]);

type WindowTitleBarOptions = Pick<
  Electron.BrowserWindowConstructorOptions,
  "titleBarOverlay" | "titleBarStyle" | "trafficLightPosition"
>;

type DesktopWindowRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopState.DesktopState
  | DesktopAssets.DesktopAssets
  | DesktopAppSettings.DesktopAppSettings
  | DesktopClientSettings.DesktopClientSettings
  | ElectronApp.ElectronApp
  | ElectronDialog.ElectronDialog
  | ElectronMenu.ElectronMenu
  | ElectronShell.ElectronShell
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow
  | DesktopRendererHistory.DesktopRendererHistory
  | PreviewManager.PreviewManager;

export type DesktopWindowError =
  | ElectronWindow.ElectronWindowCreateError
  | PreviewManager.PreviewManagerError;

export type MainWindowZoomDirection = "in" | "out" | "reset";
export type MainWindowContentsCommand = "reload" | "forceReload" | "toggleDevTools";

export class DesktopWindow extends Context.Service<
  DesktopWindow,
  {
    readonly createMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly ensureMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly revealOrCreateMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly activate: Effect.Effect<void, DesktopWindowError>;
    readonly createMainIfBackendReady: Effect.Effect<void, DesktopWindowError>;
    readonly showConnectingSplash: Effect.Effect<void>;
    readonly showConnectingServiceSplash: Effect.Effect<void>;
    readonly showUpdatingServiceSplash: Effect.Effect<void>;
    readonly handleBackendReady: (httpBaseUrl: URL) => Effect.Effect<void, DesktopWindowError>;
    readonly handleBackendNotReady: Effect.Effect<void>;
    readonly flushMainWindowBounds: Effect.Effect<void>;
    readonly prepareCaptureReveal: Effect.Effect<void>;
    readonly dispatchMenuAction: (
      action: string,
      options?: { readonly reveal?: boolean },
    ) => Effect.Effect<void, DesktopWindowError>;
    readonly dispatchSnapShotEvent: (
      event: DesktopSnapShotEvent,
    ) => Effect.Effect<void, DesktopWindowError>;
    // Electron zoom roles target focused guests; zoomMain must always target the app.
    readonly zoomMain: (direction: MainWindowZoomDirection) => Effect.Effect<void>;
    /** Lets the app's next `window.open("about:blank", name)` become a thread pop-out window. */
    readonly allowThreadPopout: (name: string, bounds?: ThreadPopoutBounds) => Effect.Effect<void>;
    readonly revealThreadPopout: (name: string) => Effect.Effect<void>;
    /** The open thread pop-out window that was admitted under `name`. */
    readonly threadPopout: (name: string) => Effect.Effect<Option.Option<Electron.BrowserWindow>>;
    /** Opens the settings window at a place in it, or brings it forward. */
    readonly openSettings: (path?: string) => Effect.Effect<void, DesktopWindowError>;
    /** Opens the window with every account's usage limits, or brings it forward. */
    readonly openLimits: () => Effect.Effect<void, DesktopWindowError>;
    /** Makes the limits window as tall as its page. */
    readonly fitLimits: (pageHeight: number) => Effect.Effect<void>;
    /** The settings or limits page with this id shows the place it was asked for. */
    readonly ownPageReady: (webContentsId: number) => Effect.Effect<void>;
    readonly setSettingsUnsaved: (unsaved: boolean) => Effect.Effect<void>;
    readonly answerSettingsClose: (proceed: boolean) => Effect.Effect<void>;
    /** False when the user keeps the settings window, and so the app, open for unsaved edits. */
    readonly confirmSettingsClose: Effect.Effect<boolean>;
    readonly runMainContentsCommand: (command: MainWindowContentsCommand) => Effect.Effect<void>;
    readonly syncAppearance: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopWindow") {}

const { logInfo: logWindowInfo, logWarning: logWindowWarning } =
  makeComponentLogger("desktop-window");

function getIconOption(
  iconPaths: DesktopAssets.DesktopIconPaths,
  platform: NodeJS.Platform,
): { icon: string } | Record<string, never> {
  if (platform === "darwin") return {};
  const ext = platform === "win32" ? "ico" : "png";
  return Option.match(iconPaths[ext], {
    onNone: () => ({}),
    onSome: (icon) => ({ icon }),
  });
}

function getInitialWindowBackgroundColor(shouldUseDarkColors: boolean): string {
  return shouldUseDarkColors ? "#000000" : "#ffffff";
}

type DisplayBounds = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

// A window snapped to a display edge can be reported 1px past that edge.
const SAVED_BOUNDS_EDGE_TOLERANCE_PX = 1;

function windowFitsWithinDisplay(
  windowBounds: DesktopAppSettings.DesktopWindowBounds,
  displayBounds: DisplayBounds,
): boolean {
  const tolerance = SAVED_BOUNDS_EDGE_TOLERANCE_PX;
  return (
    windowBounds.x >= displayBounds.x - tolerance &&
    windowBounds.y >= displayBounds.y - tolerance &&
    windowBounds.x + windowBounds.width <= displayBounds.x + displayBounds.width + tolerance &&
    windowBounds.y + windowBounds.height <= displayBounds.y + displayBounds.height + tolerance
  );
}

function overlapArea(left: DisplayBounds, right: DisplayBounds): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function displayMatching(
  bounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): DisplayBounds | undefined {
  let match: DisplayBounds | undefined;
  let matchArea = 0;
  for (const display of displays) {
    const area = overlapArea(bounds, display);
    if (area > matchArea) {
      match = display;
      matchArea = area;
    }
  }
  return match;
}

// Normal bounds of a maximized window can sit on, or straddle into, another display than the window.
function normalBoundsOnWindowDisplay(
  normalBounds: DisplayBounds,
  windowBounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): DisplayBounds {
  const target = displayMatching(windowBounds, displays);
  if (target === undefined || windowFitsWithinDisplay(normalBounds, target)) {
    return normalBounds;
  }
  const source = displayMatching(normalBounds, displays) ?? target;
  const width = Math.min(normalBounds.width, target.width);
  const height = Math.min(normalBounds.height, target.height);
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  return {
    x: clamp(target.x + normalBounds.x - source.x, target.x, target.x + target.width - width),
    y: clamp(target.y + normalBounds.y - source.y, target.y, target.y + target.height - height),
    width,
    height,
  };
}

/** A window dropped or saved partly off a screen moves onto it; one off every screen, onto `home`. */
export function resolveThreadPopoutBounds(
  requested: ThreadPopoutBounds | undefined,
  displays: readonly DisplayBounds[],
  home: DisplayBounds,
): { readonly x?: number; readonly y?: number; readonly width: number; readonly height: number } {
  const width = Math.round(requested?.width ?? THREAD_POPOUT_SIZE.width);
  const height = Math.round(requested?.height ?? THREAD_POPOUT_SIZE.height);
  /** The size that keeps most of the window on one of the screens. */
  const sizeWithin = (rooms: readonly DisplayBounds[]) =>
    rooms
      .map((room) => ({
        width: Math.min(width, room.width),
        height: Math.min(height, room.height),
      }))
      .reduce((best, size) => (size.width * size.height > best.width * best.height ? size : best));
  // Without a place, a saved size can belong to any of the screens.
  if (requested?.x === undefined || requested.y === undefined)
    return sizeWithin(requested?.width === undefined ? [home] : [home, ...displays]);
  const bounds = { x: Math.round(requested.x), y: Math.round(requested.y), width, height };
  if (displayMatching(bounds, displays) !== undefined)
    return normalBoundsOnWindowDisplay(bounds, bounds, displays);
  const size = sizeWithin([home]);
  return {
    x: Math.round(home.x + (home.width - size.width) / 2),
    y: Math.round(home.y + (home.height - size.height) / 2),
    ...size,
  };
}

function readDisplayBoundsOrEmpty(): readonly DisplayBounds[] {
  try {
    return Electron.screen.getAllDisplays().map((display) => display.bounds);
  } catch {
    return [];
  }
}

function readDisplayWorkAreasOrEmpty(): readonly DisplayBounds[] {
  try {
    return Electron.screen.getAllDisplays().map((display) => display.workArea);
  } catch {
    return [];
  }
}

function windowBoundsEqual(
  left: DesktopAppSettings.DesktopWindowBounds,
  right: DesktopAppSettings.DesktopWindowBounds,
): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

type WindowState = {
  readonly bounds: DesktopAppSettings.DesktopWindowBounds;
  readonly isMaximized: boolean;
};

export function resolveInitialMainWindowBounds(
  persistedBounds: DesktopAppSettings.DesktopWindowBounds | null,
  displays: readonly DisplayBounds[],
): DesktopAppSettings.DesktopWindowBounds | typeof DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE {
  if (
    persistedBounds !== null &&
    displays.some((display) => windowFitsWithinDisplay(persistedBounds, display))
  ) {
    return persistedBounds;
  }
  return DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE;
}

type SplashMessage =
  | "Connecting to WSL…"
  | "Connecting to background service…"
  | "Updating background service…";

function restoredOnAnotherDisplay(
  previousBounds: DisplayBounds,
  currentBounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): boolean {
  const previousDisplay = displayMatching(previousBounds, displays);
  return (
    previousDisplay !== undefined &&
    windowFitsWithinDisplay(previousBounds, previousDisplay) &&
    displayMatching(currentBounds, displays) !== previousDisplay
  );
}

// Remembers the last state seen while the window was not minimized.
function makeWindowStateReader(
  window: Electron.BrowserWindow,
  initialState: WindowState | null,
  /** Undoes what Electron itself changed in the bounds it was asked for. */
  settle: (bounds: DisplayBounds) => DisplayBounds = (bounds) => bounds,
): () => WindowState | null {
  let lastState = initialState;
  return () => {
    if (window.isDestroyed()) {
      return null;
    }
    // Minimized windows report stale state on some platforms (macOS: not maximized, the
    // pre-move normal frame; Windows: -32000), so they keep the state seen before minimizing.
    if (window.isMinimized()) {
      return lastState;
    }
    const isMaximized = window.isMaximized();
    const bounds = settle(
      window.isFullScreen() || isMaximized
        ? normalBoundsOnWindowDisplay(
            window.getNormalBounds(),
            window.getBounds(),
            readDisplayBoundsOrEmpty(),
          )
        : window.getBounds(),
    );
    const normalizedBounds = DesktopAppSettings.normalizeMainWindowBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
    lastState = normalizedBounds === null ? null : { bounds: normalizedBounds, isMaximized };
    return lastState;
  };
}

// Windows can restore a hidden-titlebar window onto the primary display, and emits move there
// before restore, so the state to return to is captured at minimize.
function returnToDisplayAfterRestore(
  window: Electron.BrowserWindow,
  readState: () => WindowState | null,
): void {
  let minimizedState: WindowState | null = null;
  const returnToDisplay = () => {
    const previous = minimizedState;
    minimizedState = null;
    if (
      previous === null ||
      window.isDestroyed() ||
      window.isMinimized() ||
      window.isFullScreen() ||
      !restoredOnAnotherDisplay(previous.bounds, window.getBounds(), readDisplayBoundsOrEmpty())
    ) {
      return;
    }
    if (window.isMaximized()) window.unmaximize();
    window.setBounds(previous.bounds);
    if (previous.isMaximized) window.maximize();
  };
  window.on("minimize", () => {
    minimizedState = readState();
  });
  window.on("restore", () => {
    // Electron drops setBounds on a maximized window while it is still emitting restore.
    setImmediate(returnToDisplay);
  });
}

function buildConnectingSplashDataUrl(
  shouldUseDarkColors: boolean,
  message: SplashMessage,
  progress: DatabaseMigrationProgress | null,
): string {
  const background = getInitialWindowBackgroundColor(shouldUseDarkColors);
  const label = shouldUseDarkColors ? "#9ca3af" : "#6b7280";
  const accent = shouldUseDarkColors ? "#f8fafc" : "#1f2937";
  const track = shouldUseDarkColors ? "rgba(248,250,252,0.18)" : "rgba(31,41,55,0.18)";
  const text = progress
    ? `Finishing update · step ${progress.current} of ${progress.total}<br><span${progress.long ? "" : ' style="visibility:hidden"'}>This step can take a while.</span>`
    : message;
  const spinner = progress || message === "Connecting to WSL…" ? "block" : "none";
  const html = renderHtml(connectingTemplate, {
    background,
    label,
    accent,
    track,
    message: text,
    spinner,
  });
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function isSameOriginRendererNavigation(input: {
  readonly applicationUrl: string;
  readonly navigationUrl: string;
}): boolean {
  try {
    const applicationUrl = new URL(input.applicationUrl);
    const navigationUrl = new URL(input.navigationUrl);
    // Node serializes custom-scheme origins as "null", even for different hosts and schemes.
    return (
      applicationUrl.host !== "" &&
      navigationUrl.protocol === applicationUrl.protocol &&
      navigationUrl.host === applicationUrl.host
    );
  } catch {
    return false;
  }
}

function isRetryableDevelopmentRendererLoadFailure(input: {
  readonly applicationUrl: string;
  readonly errorCode: number;
  readonly isMainFrame: boolean;
  readonly validatedUrl: string;
}): boolean {
  return (
    input.isMainFrame &&
    DEVELOPMENT_RETRYABLE_LOAD_ERROR_CODES.has(input.errorCode) &&
    isSameOriginRendererNavigation({
      applicationUrl: input.applicationUrl,
      navigationUrl: input.validatedUrl,
    })
  );
}

function concealPendingQuitWindow(
  window: Pick<
    Electron.BrowserWindow,
    "isDestroyed" | "isFullScreen" | "setFullScreen" | "setOpacity"
  >,
): void {
  if (window.isDestroyed()) return;
  if (window.isFullScreen()) {
    window.setFullScreen(false);
  }
  // Linux lacks Electron window opacity; release-gated quits remain visible there.
  window.setOpacity(0);
}

/** Wayland does not tell an app where its windows are. */
function windowPositionsKnown(platform: NodeJS.Platform): boolean {
  return (
    platform !== "linux" || Electron.app.commandLine.getSwitchValue("ozone-platform") !== "wayland"
  );
}

const titleBarHeight = (platform: NodeJS.Platform, low: boolean) =>
  platform === "win32" || low ? LOW_TITLEBAR_HEIGHT : WORKSPACE_TOPBAR_HEIGHT;

function getWindowTitleBarOptions(
  shouldUseDarkColors: boolean,
  platform: NodeJS.Platform,
  /** The VS Code-like layout: its title bar is one row with the tabs. */
  low: boolean,
): WindowTitleBarOptions {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: {
        x: 16,
        y: WORKSPACE_TOPBAR_HEIGHT / 2 - MACOS_WINDOW_BUTTON_RADIUS,
      },
    };
  }

  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: TITLEBAR_COLOR,
      height: titleBarHeight(platform, low),
      symbolColor: shouldUseDarkColors ? TITLEBAR_DARK_SYMBOL_COLOR : TITLEBAR_LIGHT_SYMBOL_COLOR,
    },
  };
}

function syncWindowAppearance(
  window: Electron.BrowserWindow,
  hasTitleBarOverlay: boolean,
  shouldUseDarkColors: boolean,
  platform: NodeJS.Platform,
  low: boolean,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (window.isDestroyed()) {
      return;
    }

    window.setBackgroundColor(getInitialWindowBackgroundColor(shouldUseDarkColors));
    const { titleBarOverlay } = getWindowTitleBarOptions(shouldUseDarkColors, platform, low);
    if (hasTitleBarOverlay && typeof titleBarOverlay === "object") {
      window.setTitleBarOverlay(titleBarOverlay);
    }
  });
}

type RevealSubscription = (listener: () => void) => void;

function bindFirstRevealTrigger(
  subscribers: readonly RevealSubscription[],
  reveal: () => void,
): void {
  let revealed = false;
  const fire = () => {
    if (revealed) return;
    revealed = true;
    reveal();
  };
  for (const subscribe of subscribers) {
    subscribe(fire);
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  const isWsl = environment.platform === "linux" && (env.WSL_DISTRO_NAME || env.WSL_INTEROP);
  const desktopState = yield* DesktopState.DesktopState;
  const assets = yield* DesktopAssets.DesktopAssets;
  const electronMenu = yield* ElectronMenu.ElectronMenu;
  const electronShell = yield* ElectronShell.ElectronShell;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const previewManager = yield* PreviewManager.PreviewManager;
  const previewPasskeys = yield* PreviewPasskeys.PreviewPasskeys;
  const primaryPaste = yield* DesktopPrimaryPaste.DesktopPrimaryPaste;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;
  const backendReadyRef = yield* Ref.make(false);
  let backendHasStarted = false;
  let mainClosedDuringStartup = false;
  const splashWindowRef = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
  const context = yield* Effect.context<DesktopWindowRuntimeServices>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const runSync = Effect.runSyncWith(context);
  const isAttachedToService = Effect.map(
    Ref.get(desktopState.localBackendAttachment),
    (attachment) => Option.isSome(attachment) && attachment.value.owner.serviceManaged === true,
  );
  const closeChoiceLabels = (attachedToService: boolean): Record<CloseDialogChoice, string> => ({
    hide: m(msg("Hide to system tray")),
    "app-only": m(msg("Quit app only")),
    "app-and-service": m(msg("Quit app and service")),
    quit: attachedToService ? m(msg("Quit app only")) : m(msg("Quit")),
  });
  const savedKeepRunning = Effect.map(clientSettings.get, (stored) =>
    Option.match(stored, { onNone: () => false, onSome: (saved) => saved.keepRunningInTray }),
  );
  const saveKeepRunning = Effect.fnUntraced(function* (keepRunningInTray: boolean) {
    const stored = yield* clientSettings.get;
    yield* clientSettings.set({
      ...Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS),
      keepRunningInTray,
    });
    yield* Ref.set(desktopState.closeToTray, keepRunningInTray);
  });
  const handleWindowClose = Effect.fn("desktop.window.handleClose")(function* (
    window: Electron.BrowserWindow,
  ) {
    yield* Ref.set(desktopState.pendingQuitChoice, Option.none());
    // Hidden without an icon, the app would run with no way to see or stop it.
    const canHide =
      (yield* Ref.get(desktopState.trayActive)) &&
      (environment.platform !== "linux" || (yield* linuxTrayHostAvailable));
    if (window.isDestroyed() || (yield* Ref.get(desktopState.quitting))) return;
    const attachedToService = yield* isAttachedToService;
    const decision = closeDecision({
      // The state says so only while there is an icon.
      keepsRunning: (yield* Ref.get(desktopState.closeToTray)) || (yield* savedKeepRunning),
      behavior: (yield* desktopSettings.get).closeWindowBehavior,
      attachedToService,
      canHide,
    });
    if (decision === "hide") return window.hide();
    if (decision === "stop-quit") {
      yield* Ref.set(desktopState.pendingQuitChoice, Option.some("app-and-service"));
    }
    if (decision !== "ask") return yield* electronApp.quit;
    const choices = closeDialogChoices({ attachedToService, canHide });
    const labels = closeChoiceLabels(attachedToService);
    const result = yield* electronDialog.showMessageBox(
      {
        type: "question",
        title: m(msg("Close T3 Code")),
        message: m(msg("What should happen when you close the T3 Code window?")),
        buttons: [...choices.map((choice) => labels[choice]), m(msg("Cancel"))],
        defaultId: 0,
        cancelId: choices.length,
        checkboxLabel: m(msg("Remember my choice")),
        checkboxChecked: false,
      },
      window,
    );
    const choice = choices[result.response];
    if (choice === undefined || (yield* Ref.get(desktopState.quitting))) return;
    if (result.checkboxChecked) {
      if (choice === "hide" || (yield* savedKeepRunning)) {
        yield* saveKeepRunning(choice === "hide");
      }
      if (choice !== "hide") {
        yield* desktopSettings.setCloseWindowBehavior(choice === "quit" ? "app-only" : choice);
      }
      yield* electronWindow.sendAll(CLIENT_SETTINGS_SAVED_CHANNEL);
    }
    if (choice === "hide") {
      if (!window.isDestroyed()) window.hide();
      return;
    }
    if (attachedToService) {
      yield* Ref.set(
        desktopState.pendingQuitChoice,
        Option.some(choice === "app-and-service" ? "app-and-service" : "app-only"),
      );
    }
    yield* electronApp.quit;
  });
  const mainWindowMutex = yield* Semaphore.make(1);
  const pendingMainReveals = new WeakMap<Electron.BrowserWindow, Effect.Effect<void>>();
  const revealMain = Effect.fn("desktop.window.revealMain")((window: Electron.BrowserWindow) =>
    Effect.suspend(() => pendingMainReveals.get(window) ?? electronWindow.reveal(window)),
  );
  let flushMainWindowBounds: Effect.Effect<void> = Effect.void;
  let remoteRequestHeaderOwner: Electron.BrowserWindow | null = null;
  // A thread pop-out is an empty window the main renderer draws into, so it shares that page's
  // process and state. One IPC call from the app's top frame buys one window with that name.
  const allowedThreadPopouts = new Map<string, ThreadPopoutBounds | undefined>();
  const threadPopouts = new Map<string, Electron.BrowserWindow>();
  // The theme as of the last sync, for the title bar of a pop-out opened after it.
  let shouldUseDarkColors = false;
  let lowTitleBar = false;
  const readLayout = clientSettings.get.pipe(
    Effect.map((settings) => Option.getOrNull(settings)?.layoutMode === "vscode"),
    Effect.orElseSucceed(() => false),
    Effect.map((low) => {
      lowTitleBar = low;
    }),
  );
  const pageWebContentsIds = new Set<number>();
  // Links, context menu and quit shortcut of another window with the app's page, as the main
  // window has them.
  let dressAppWindow = (_window: Electron.BrowserWindow): void => {};
  // Set below, where the settings and limits windows are made.
  let prepareWindows = (_delayMs: number): void => {};
  let discardPreparedWindows: Effect.Effect<void> = Effect.void;

  const dismissConnectingSplash = Effect.gen(function* () {
    const splash = yield* Ref.getAndSet(splashWindowRef, Option.none());
    if (Option.isSome(splash) && !splash.value.isDestroyed()) {
      splash.value.close();
    }
  });

  // Electron's first-window fallback can select the unregistered connecting splash; exclude it so main creation retries.
  const withoutSplash = (window: Option.Option<Electron.BrowserWindow>) =>
    Ref.get(splashWindowRef).pipe(
      Effect.map((splash) =>
        Option.isSome(splash) && Option.isSome(window) && window.value === splash.value
          ? Option.none<Electron.BrowserWindow>()
          : window,
      ),
    );

  const currentMainWindow = electronWindow.currentMainOrFirst.pipe(Effect.flatMap(withoutSplash));

  const zoomWindow = Effect.fn("desktop.window.zoomWindow")(function* (
    window: Electron.BrowserWindow,
    direction: MainWindowZoomDirection,
  ) {
    const webContents = window.webContents;
    webContents.setZoomLevel(
      direction === "reset" ? 0 : webContents.getZoomLevel() + (direction === "in" ? 0.5 : -0.5),
    );
    if (environment.platform === "darwin") syncMacosWindowButtons(window);
    for (const popout of threadPopouts.values()) {
      popout.webContents.setZoomLevel(webContents.getZoomLevel());
      if (environment.platform === "darwin") syncMacosWindowButtons(popout);
    }
    // App zoom propagates to guests; restore each preview's own zoom.
    yield* previewManager.reapplyZoom();
  });

  const createWindow = Effect.fn("desktop.window.createWindow")(function* (): Effect.fn.Return<
    Option.Option<Electron.BrowserWindow>,
    DesktopWindowError
  > {
    if (yield* Ref.get(desktopState.quitting)) return Option.none();
    yield* previewManager.getBrowserSession();
    const applicationUrl = getDesktopUrl(environment.isDevelopment);
    const iconPaths = yield* assets.iconPaths;
    const iconOption = getIconOption(iconPaths, environment.platform);
    shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
    yield* readLayout;
    const persistedSettings = yield* desktopSettings.get;
    const persistedBounds = persistedSettings.mainWindowBounds;
    const displayBoundsResult = yield* Effect.sync(() => {
      try {
        return {
          _tag: "Success" as const,
          bounds: Electron.screen.getAllDisplays().map((display) => display.bounds),
        };
      } catch (cause) {
        return { _tag: "Failure" as const, cause };
      }
    });
    const displayBounds =
      displayBoundsResult._tag === "Success"
        ? displayBoundsResult.bounds
        : yield* logWindowWarning("failed to read connected displays; using defaults", {
            cause: displayBoundsResult.cause,
          }).pipe(Effect.as<readonly Electron.Rectangle[]>([]));
    const initialBounds = resolveInitialMainWindowBounds(persistedBounds, displayBounds);
    const restoredPersistedBounds = persistedBounds !== null && initialBounds === persistedBounds;
    if (persistedBounds !== null && initialBounds === DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE) {
      yield* logWindowWarning("saved main window bounds could not be restored; using defaults");
    }
    if (yield* Ref.get(desktopState.quitting)) return Option.none();
    const window = yield* electronWindow.create({
      ...initialBounds,
      minWidth: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.width,
      minHeight: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.height,
      show: false,
      autoHideMenuBar: true,
      ...(environment.platform === "darwin" ? { disableAutoHideCursor: true } : {}),
      backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
      ...iconOption,
      title: environment.displayName,
      ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform, lowTitleBar),
      webPreferences: {
        preload: environment.preloadPath,
        scrollBounce: true,
        // Hidden-renderer throttling stalls first paint; re-enable it after the first reveal.
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true,
        // Guest fullscreen propagates to the embedder; both must opt out to keep it inside the webview.
        // The app's own fullscreen elements reach OS fullscreen through syncHtmlFullscreen.
        disableHtmlFullscreenWindowResize: true,
      },
    });
    if (yield* Ref.get(desktopState.quitting)) {
      yield* electronWindow.destroyAll;
      return Option.none();
    }

    // See `popout.setBounds` below: a restored window would come back larger each time.
    if (restoredPersistedBounds) window.setBounds(persistedBounds);

    if (isWsl) WslImagePaste.trackWslImagePaste(window.webContents);
    pendingMainReveals.set(window, Effect.void);
    yield* rendererHistory.register(window.webContents, { surface: "main" });
    if (environment.platform === "darwin") {
      window.setAutoHideCursor(false);
    }
    let boundsPersistFiber: Fiber.Fiber<void, never> | undefined;
    let pendingBoundsPersistFiber: Fiber.Fiber<void, never> | undefined;
    let boundsPersistenceEnabled = persistedBounds === null || restoredPersistedBounds;
    const readPersistableState = makeWindowStateReader(
      window,
      restoredPersistedBounds
        ? { bounds: persistedBounds, isMaximized: persistedSettings.mainWindowMaximized }
        : null,
      (bounds) => (restoredPersistedBounds ? settledWindowBounds(bounds, persistedBounds) : bounds),
    );
    const fallbackWindowBounds = boundsPersistenceEnabled
      ? null
      : (readPersistableState()?.bounds ?? null);
    const fallbackWindowMaximized = persistedSettings.mainWindowMaximized;
    const persistCurrentBounds = (): Fiber.Fiber<void, never> | undefined => {
      if (!boundsPersistenceEnabled) {
        return pendingBoundsPersistFiber;
      }
      const state = readPersistableState();
      if (state === null) {
        return pendingBoundsPersistFiber;
      }
      pendingBoundsPersistFiber = runFork(
        desktopSettings.setMainWindowBounds(state.bounds, state.isMaximized).pipe(
          Effect.asVoid,
          Effect.catch((error) =>
            logWindowWarning("failed to persist main window bounds", {
              message: error.message,
            }),
          ),
        ),
      );
      return pendingBoundsPersistFiber;
    };
    const scheduleBoundsPersist = () => {
      const state = readPersistableState();
      if (
        !boundsPersistenceEnabled &&
        (state === null ||
          (fallbackWindowBounds !== null &&
            windowBoundsEqual(state.bounds, fallbackWindowBounds) &&
            state.isMaximized === fallbackWindowMaximized))
      ) {
        return;
      }
      boundsPersistenceEnabled = true;
      if (boundsPersistFiber !== undefined) {
        const fiber = boundsPersistFiber;
        boundsPersistFiber = undefined;
        runFork(Fiber.interrupt(fiber));
      }
      boundsPersistFiber = runFork(
        Effect.sleep(MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS).pipe(
          Effect.andThen(
            Effect.sync(() => {
              boundsPersistFiber = undefined;
              void persistCurrentBounds();
            }),
          ),
        ),
      );
    };
    const clearBoundsPersist = () => {
      if (boundsPersistFiber === undefined) {
        return;
      }
      const fiber = boundsPersistFiber;
      boundsPersistFiber = undefined;
      runFork(Fiber.interrupt(fiber));
    };
    const flushBoundsPersist = Effect.sync(() => {
      clearBoundsPersist();
      return persistCurrentBounds();
    }).pipe(
      Effect.flatMap((fiber) =>
        fiber === undefined ? Effect.void : Fiber.join(fiber).pipe(Effect.asVoid),
      ),
    );
    flushMainWindowBounds = flushBoundsPersist;

    yield* previewManager.setMainWindow(window);
    if (yield* Ref.get(desktopState.quitting)) {
      yield* electronWindow.destroyAll;
      return Option.none();
    }
    window.webContents.on("dom-ready", () => {
      void trackHostComposition(window.webContents).catch(() => {});
    });
    window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
      if (
        typeof params.partition !== "string" ||
        !previewManager.isBrowserPartition(params.partition)
      ) {
        event.preventDefault();
        return;
      }
      // The guest always runs the app's own preload, whatever the element asked for.
      webPreferences.preload = environment.previewPickPreloadPath;
      webPreferences.sandbox = true;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.disableHtmlFullscreenWindowResize = true;
      // Default mode keys zoom by host across the partition and resets it to app zoom on every
      // cross-document commit; isolated keeps each tab's zoom on its own frame across navigations.
      webPreferences.zoomMode = "isolated";
      if (previewPasskeys.bridgeEnabled) {
        webPreferences.additionalArguments = [
          ...(webPreferences.additionalArguments ?? []),
          PASSKEY_BRIDGE_ARGUMENT,
        ];
      }
      if (!primaryPaste.enabled) {
        webPreferences.additionalArguments = [
          ...(webPreferences.additionalArguments ?? []),
          PRIMARY_PASTE_DISABLED_ARGUMENT,
        ];
      }
    });

    const contextMenuContents = new WeakSet<Electron.WebContents>();
    const installContextMenu = (
      ownerWindow: Electron.BrowserWindow,
      contents: Electron.WebContents,
      isBrowserContents = false,
    ): void => {
      if (contextMenuContents.has(contents)) return;
      contextMenuContents.add(contents);
      contents.on("context-menu", (event, params) => {
        event.preventDefault();
        if (contents.isDestroyed() || ownerWindow.isDestroyed()) return;
        // Right-clicking a guest may leave native editing roles targeting the host renderer.
        contents.focus();

        const entries = editMenuEntries(params, isBrowserContents);
        const menuTemplate: Electron.MenuItemConstructorOptions[] = [];

        if (isBrowserContents) {
          menuTemplate.push(
            {
              label: m(msg("Reload")),
              click: () => {
                if (!contents.isDestroyed()) contents.reload();
              },
            },
            { type: "separator" },
          );
        }

        if (params.misspelledWord) {
          for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
            menuTemplate.push({
              label: suggestion,
              click: () => {
                if (!contents.isDestroyed()) contents.replaceMisspelling(suggestion);
              },
            });
          }
          if (params.dictionarySuggestions.length === 0) {
            menuTemplate.push({ label: m(msg("No suggestions")), enabled: false });
          }
          menuTemplate.push({ type: "separator" });
        }

        if (Option.isSome(ElectronShell.parseSafeExternalUrl(params.linkURL))) {
          menuTemplate.push(
            {
              label: m(msg("Copy Link")),
              click: () => {
                void runPromise(electronShell.copyText(params.linkURL));
              },
            },
            { type: "separator" },
          );
        }

        const mailtoAddress = parseMailtoAddress(params.linkURL);
        if (Option.isSome(mailtoAddress)) {
          menuTemplate.push(
            {
              label: m(msg("Copy Email Address")),
              click: () => {
                void runPromise(electronShell.copyText(mailtoAddress.value));
              },
            },
            { type: "separator" },
          );
        }

        if (params.mediaType === "image") {
          menuTemplate.push({
            label: m(msg("Copy Image")),
            click: () => {
              void runPromise(
                Effect.tryPromise({
                  try: () =>
                    copyContextMenuImage(contents, params, (png) =>
                      runPromise(writeClipboardPng(png)),
                    ),
                  catch: (cause) => new ContextMenuImageCopyError({ cause }),
                }).pipe(Effect.catch(() => logWindowWarning("failed to copy context-menu image"))),
              );
            },
          });
          menuTemplate.push({ type: "separator" });
        }

        const editItems: Record<EditMenuEntry, Electron.MenuItemConstructorOptions> = {
          cut: {
            role: "cut",
            label: m(msg({ context: "Edit menu item" })`Cut`),
            enabled: params.editFlags.canCut,
          },
          copy: {
            role: "copy",
            label: m(msg({ context: "Edit menu item" })`Copy`),
            enabled: params.editFlags.canCopy,
          },
          paste: {
            role: "paste",
            label: m(msg({ context: "Edit menu item" })`Paste`),
            enabled: params.editFlags.canPaste,
          },
          selectAll: {
            role: "selectAll",
            label: m(msg({ context: "Edit menu item" })`Select All`),
            enabled: params.editFlags.canSelectAll,
          },
        };
        menuTemplate.push(...entries.map((entry) => editItems[entry]));
        if (menuTemplate.at(-1)?.type === "separator") menuTemplate.pop();
        if (menuTemplate.length === 0) return;

        void runPromise(
          electronMenu.popupTemplate({
            window: ownerWindow,
            template: menuTemplate,
            ...(params.frame ? { frame: params.frame } : {}),
            source: Option.some(params.menuSourceType),
          }),
        );
      });
      contents.on("did-create-window", (popup) => {
        installContextMenu(popup, popup.webContents, isBrowserContents);
      });
    };
    installContextMenu(window, window.webContents);
    window.webContents.on("did-attach-webview", (_event, contents) => {
      installContextMenu(window, contents, true);
      void runPromise(previewManager.prepareWebview(contents));
    });

    // Popups from every frame in this window arrive here without a caller, so only web links
    // pass. The app opens editors and other applications over IPC.
    const openWebLink = ({ url }: { readonly url: string }) => {
      if (Option.isSome(ElectronShell.parseWebExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
      return { action: "deny" } as const;
    };
    window.webContents.setWindowOpenHandler((details) => {
      const requested = allowedThreadPopouts.get(details.frameName);
      if (details.url !== "about:blank" || !allowedThreadPopouts.delete(details.frameName)) {
        return openWebLink(details);
      }
      const { workArea } = Electron.screen.getDisplayMatching(window.getBounds());
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          ...resolveThreadPopoutBounds(
            requested,
            // A new window keeps clear of the taskbar; a saved one goes back to where it was.
            requested?.width === undefined
              ? readDisplayWorkAreasOrEmpty()
              : readDisplayBoundsOrEmpty(),
            workArea,
          ),
          minWidth: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.width,
          minHeight: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.height,
          autoHideMenuBar: true,
          backgroundColor: window.getBackgroundColor(),
          ...iconOption,
          // The chat draws its own header, like the main window.
          ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform, lowTitleBar),
        },
      };
    });
    // Chromium asks this before handing a navigation to an OS protocol handler, and grants it
    // when nothing answers. External links are opened through ElectronShell only.
    window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(permission !== "openExternal"),
    );
    // macOS's native checker follows the system languages; elsewhere Chromium keeps en-US.
    if (environment.platform !== "darwin") {
      const session = window.webContents.session;
      const spellCheckerLanguages = resolveSpellCheckerLanguages(
        session.getSpellCheckerLanguages(),
        yield* electronApp.preferredSystemLanguages,
        session.availableSpellCheckerLanguages,
      );
      if (spellCheckerLanguages) session.setSpellCheckerLanguages(spellCheckerLanguages);
    }
    window.webContents.on("will-navigate", (event, url) => {
      if (
        isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: url,
        })
      ) {
        return;
      }

      event.preventDefault();
      if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
    });

    const quitShortcut = makeQuitShortcutHandler({
      platform: environment.platform,
      getMode: () =>
        runPromise(
          Effect.map(
            clientSettings.get,
            Option.match({
              onNone: () => DEFAULT_CLIENT_SETTINGS.confirmQuit,
              onSome: (settings) => settings.confirmQuit,
            }),
          ),
        ),
      watchKeyHold: environment.platform === "darwin" ? watchMacKeyHold : undefined,
      notify: (hint) => {
        if (!window.isDestroyed()) {
          window.webContents.send(QUIT_SHORTCUT_CHANNEL, hint);
        }
      },
      // Hold focus until shortcut release so remaining repeats cannot reach the next app.
      concealWindow: () => {
        concealPendingQuitWindow(window);
        for (const popout of threadPopouts.values()) {
          concealPendingQuitWindow(popout);
        }
      },
      quit: () => {
        void runPromise(electronApp.quit);
      },
    });
    const appShortcuts: typeof quitShortcut = (event, input) => {
      quitShortcut(event, input);
      // Off macOS the menu gets a key only if the page leaves it, and a focused terminal does not.
      if (environment.platform === "darwin" || input.type !== "keyDown" || input.isAutoRepeat)
        return;
      if (!input.control || input.alt || input.shift || input.meta || input.key !== ",") return;
      event.preventDefault();
      runFork(
        openSettings().pipe(
          Effect.catch((error) =>
            logWindowWarning("failed to open settings", { message: error.message }),
          ),
        ),
      );
    };
    dressAppWindow = (appWindow) => {
      installContextMenu(appWindow, appWindow.webContents);
      appWindow.webContents.setWindowOpenHandler(openWebLink);
      appWindow.webContents.on("before-input-event", appShortcuts);
    };
    window.webContents.on("did-create-window", (popout, { frameName, options }) => {
      threadPopouts.set(frameName, popout);
      const { x, y, width = 0, height = 0 } = options;
      const requested = { ...(x === undefined || y === undefined ? {} : { x, y }), width, height };
      // Electron sets a new window's bounds several times, and at a scale like 125 % each round
      // makes it larger.
      popout.setBounds(requested);
      // The app runs in this window's page. A covered or minimized page stops its frames,
      // timers and resize observers, which would freeze every pop-out it draws.
      holdBackgroundThrottlingOff(window.webContents, "thread-popouts", true);
      popout.webContents.setZoomLevel(window.webContents.getZoomLevel());
      if (environment.platform === "darwin") syncMacosWindowButtons(popout);
      // The page that draws the pop-out runs in this window, so it hears the pop-out's state here.
      // A pop-out opened from a full screen window starts full screen without an enter event.
      // The page subscribes in the same task as `window.open`, so this message cannot beat it.
      if (popout.isFullScreen()) {
        window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, true, frameName);
      }
      onFullscreenChange(popout, (fullscreen) => {
        if (!fullscreen && environment.platform === "darwin") syncMacosWindowButtons(popout);
        if (!window.isDestroyed()) {
          window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, fullscreen, frameName);
        }
      });
      const reportBounds = () => {
        if (window.isDestroyed() || popout.isDestroyed() || popout.isMinimized()) return;
        const { x, y, width, height } = settledWindowBounds(
          popout.isMaximized() || popout.isFullScreen()
            ? popout.getNormalBounds()
            : popout.getBounds(),
          requested,
        );
        const bounds: ThreadPopoutBounds = {
          ...(windowPositionsKnown(environment.platform) ? { x, y } : {}),
          width,
          height,
        };
        window.webContents.send(THREAD_POPOUT_BOUNDS_CHANNEL, frameName, bounds);
      };
      let pendingReport: Fiber.Fiber<void> | undefined;
      const scheduleReport = () => {
        if (pendingReport !== undefined) runFork(Fiber.interrupt(pendingReport));
        pendingReport = runFork(
          Effect.sleep(MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS).pipe(
            Effect.andThen(Effect.sync(reportBounds)),
          ),
        );
      };
      reportBounds();
      popout.on("move", scheduleReport);
      popout.on("resize", scheduleReport);
      if (environment.platform === "win32") {
        const readPopoutState = makeWindowStateReader(popout, null);
        readPopoutState();
        popout.on("resize", readPopoutState);
        popout.on("move", readPopoutState);
        popout.on("maximize", readPopoutState);
        popout.on("unmaximize", readPopoutState);
        returnToDisplayAfterRestore(popout, readPopoutState);
      }
      popout.webContents.setWindowOpenHandler(openWebLink);
      // A focused pop-out must not let the quit shortcut skip its confirmation.
      popout.webContents.on("before-input-event", appShortcuts);
      if (isWsl) WslImagePaste.trackWslImagePaste(popout.webContents);
      // The document must stay the empty one the app draws into.
      popout.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
          void runPromise(electronShell.openExternal(url));
        }
      });
      popout.once("closed", () => {
        threadPopouts.delete(frameName);
        if (threadPopouts.size === 0 && !window.isDestroyed()) {
          holdBackgroundThrottlingOff(window.webContents, "thread-popouts", false);
        }
      });
    });
    // A pop-out is empty once the page that draws it reloads, crashes or closes.
    const closeThreadPopouts = () => {
      for (const popout of threadPopouts.values()) popout.destroy();
    };
    // A committed load replaces the page. A link that `will-navigate` cancels does not.
    window.webContents.on("did-navigate", closeThreadPopouts);
    const altMenuTap =
      environment.platform === "darwin"
        ? undefined
        : makeAltMenuTap(() => {
            if (window.isDestroyed()) return;
            Electron.Menu.getApplicationMenu()?.popup({
              window,
              x: 0,
              y: titleBarHeight(environment.platform, lowTitleBar),
            });
          });
    if (altMenuTap) {
      window.on("blur", altMenuTap.reset);
    }
    // A focused Browser page receives the keys instead of the app page.
    window.webContents.on("did-attach-webview", (_event, contents) => {
      contents.on("before-input-event", (inputEvent, input) => {
        // Agent input reaches unfocused pages too; only a page holding keyboard focus counts.
        if (window.isDestroyed() || !contents.isFocused() || contents.focusedFrame === null) {
          return;
        }
        appShortcuts(inputEvent, input);
        if (window.isDestroyed()) return;
        altMenuTap?.onKey(input);
      });
      if (altMenuTap) {
        contents.on("input-event", (_inputEvent, input) => {
          if (input.type === "mouseDown" || input.type === "mouseWheel") altMenuTap.disarm();
        });
      }
    });
    window.webContents.on("before-input-event", (event, input) => {
      appShortcuts(event, input);
      if (window.isDestroyed()) return;
      altMenuTap?.onKey(input);
      // Cmd/Ctrl+W reaches the renderer; DevTools uses the native menu shortcut.
      window.webContents.setIgnoreMenuShortcuts(
        (environment.platform === "darwin" ? input.meta : input.control) &&
          !input.alt &&
          !input.shift &&
          input.key.toLowerCase() === "w",
      );
      // A held Cmd/Ctrl+W closes one tab or terminal, not each one behind it.
      if (input.type !== "keyDown" || !input.isAutoRepeat) return;
      const modifier = environment.platform === "darwin" ? input.meta : input.control;
      if (modifier && !input.alt && !input.shift && input.key.toLowerCase() === "w") {
        event.preventDefault();
      }
    });
    window.webContents.on("input-event", (_event, input) => {
      if (window.isDestroyed()) return;
      if (input.type === "mouseDown" || input.type === "mouseWheel") altMenuTap?.disarm();
      if (input.type === "gestureScrollBegin") {
        window.webContents.send(TRACKPAD_SCROLL_BEGIN_CHANNEL);
      } else if (input.type === "gestureScrollEnd") {
        window.webContents.send(TRACKPAD_SCROLL_END_CHANNEL);
      }
    });
    // Ctrl+wheel bypasses menus; guest contents emit their own zoom-changed event.
    window.webContents.on("zoom-changed", (_event, direction) => {
      if (window.isDestroyed()) return;
      runFork(zoomWindow(window, direction));
    });

    // The renderer titles the window after the open thread; only a blank title
    // falls back to the app name.
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(environment.displayName);
    });
    window.on("resize", scheduleBoundsPersist);
    window.on("move", scheduleBoundsPersist);
    window.on("maximize", scheduleBoundsPersist);
    window.on("unmaximize", scheduleBoundsPersist);
    let sessionEnding = false;
    // A session-end query can be canceled; bypass the tray only once logoff is final.
    window.on("session-end", () => {
      sessionEnding = true;
    });
    let closing = false;
    window.on("close", (event) => {
      runFork(flushBoundsPersist);
      // macOS keeps the app alive after its window closes, so it closes normally.
      if (sessionEnding || environment.platform === "darwin") return;
      if (runSync(Ref.get(desktopState.quitting))) return;
      event.preventDefault();
      if (environment.platform === "win32" && runSync(Ref.get(desktopState.closeToTray))) {
        window.hide();
        return;
      }
      if (closing) return;
      closing = true;
      runFork(
        handleWindowClose(window).pipe(
          Effect.catchCause((cause) =>
            logWindowWarning("failed to handle closing the window", { cause }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              closing = false;
            }),
          ),
        ),
      );
    });
    // While a pop-out holds throttling off, this page reads as visible even when minimized or hidden.
    const sendHiddenState = () => {
      if (window.isDestroyed()) return;
      window.webContents.send(
        WINDOW_HIDDEN_STATE_CHANNEL,
        window.isMinimized() || !window.isVisible(),
      );
    };
    window.on("minimize", sendHiddenState);
    window.on("restore", sendHiddenState);
    if (environment.platform === "win32") {
      returnToDisplayAfterRestore(window, readPersistableState);
    }
    window.on("hide", sendHiddenState);
    window.on("show", sendHiddenState);

    if (environment.platform === "darwin") {
      // Mouse drivers can deliver Back/Forward as macOS swipe gestures instead of buttons.
      window.on("swipe", (_event, direction) => {
        const history = window.webContents.navigationHistory;
        if (direction === "left" && history.canGoBack()) history.goBack();
        else if (direction === "right" && history.canGoForward()) history.goForward();
      });
    }
    onFullscreenChange(window, (fullscreen) => {
      if (!fullscreen && environment.platform === "darwin") syncMacosWindowButtons(window);
      window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, fullscreen);
    });

    let developmentLoadRetryIndex = 0;
    let developmentLoadRetryFiber: Fiber.Fiber<void, never> | undefined;
    let rendererRecoveryTimestamps: number[] = [];
    const clearDevelopmentLoadRetry = () => {
      if (developmentLoadRetryFiber === undefined) {
        return;
      }
      const retryFiber = developmentLoadRetryFiber;
      developmentLoadRetryFiber = undefined;
      runFork(Fiber.interrupt(retryFiber));
    };
    const loadApplication = () => {
      if (window.isDestroyed()) {
        return;
      }
      void window.loadURL(applicationUrl).catch(() => undefined);
    };
    const scheduleDevelopmentLoadRetry = () => {
      if (developmentLoadRetryFiber !== undefined || window.isDestroyed()) {
        return undefined;
      }

      const retryIndex = Math.min(
        developmentLoadRetryIndex,
        DEVELOPMENT_LOAD_RETRY_DELAYS_MS.length - 1,
      );
      const retryInMs = DEVELOPMENT_LOAD_RETRY_DELAYS_MS[retryIndex] ?? 2_000;
      developmentLoadRetryIndex += 1;
      developmentLoadRetryFiber = runFork(
        Effect.sleep(retryInMs).pipe(
          Effect.andThen(
            Effect.sync(() => {
              developmentLoadRetryFiber = undefined;
              if (!window.isDestroyed()) {
                loadApplication();
              }
            }),
          ),
        ),
      );
      return retryInMs;
    };

    window.webContents.on("did-finish-load", () => {
      if (
        environment.isDevelopment &&
        !isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: window.webContents.getURL(),
        })
      ) {
        return;
      }
      clearDevelopmentLoadRetry();
      developmentLoadRetryIndex = 0;
      // Also after a reload, which may have brought another frontend or server.
      runFork(discardPreparedWindows);
      prepareWindows(PREPARE_AFTER_START_MS);
      if (environment.platform === "darwin") syncMacosWindowButtons(window);
    });
    window.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) {
          return;
        }
        const retryInMs =
          environment.isDevelopment &&
          isRetryableDevelopmentRendererLoadFailure({
            applicationUrl,
            errorCode,
            isMainFrame,
            validatedUrl: validatedURL,
          })
            ? scheduleDevelopmentLoadRetry()
            : undefined;
        void runPromise(
          logWindowWarning("main window failed to load", {
            errorCode,
            errorDescription,
            url: validatedURL,
            ...(retryInMs === undefined ? {} : { retryInMs }),
          }),
        );
      },
    );
    window.webContents.on("render-process-gone", (_event, details) => {
      closeThreadPopouts();
      const recoverable =
        details.reason === "crashed" ||
        details.reason === "oom" ||
        details.reason === "killed" ||
        details.reason === "abnormal-exit";

      runFork(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          rendererRecoveryTimestamps = rendererRecoveryTimestamps.filter(
            (timestamp) => now - timestamp < RENDERER_RECOVERY_WINDOW_MS,
          );
          const shouldRecover = recoverable && !window.isDestroyed();
          // Past the budget, wait for the oldest attempt to leave the window instead of
          // giving up, so a crash loop backs off but never leaves the window blank.
          const oldestAttempt =
            rendererRecoveryTimestamps.length >= RENDERER_RECOVERY_MAX_ATTEMPTS
              ? rendererRecoveryTimestamps[
                  rendererRecoveryTimestamps.length - RENDERER_RECOVERY_MAX_ATTEMPTS
                ]
              : undefined;
          const reloadInMs =
            oldestAttempt === undefined
              ? RENDERER_RECOVERY_RELOAD_DELAY_MS
              : Math.max(
                  RENDERER_RECOVERY_RELOAD_DELAY_MS,
                  oldestAttempt + RENDERER_RECOVERY_WINDOW_MS - now,
                );
          yield* logWindowWarning("main window render process gone", {
            reason: details.reason,
            exitCode: details.exitCode,
            recovering: shouldRecover,
            ...(shouldRecover ? { reloadInMs } : {}),
          });
          if (!shouldRecover) {
            return;
          }
          rendererRecoveryTimestamps.push(now + reloadInMs);
          yield* Effect.sleep(reloadInMs);
          if (!window.isDestroyed()) {
            loadApplication();
          }
        }),
      );
    });

    const revealSubscribers: RevealSubscription[] = [(fire) => window.once("ready-to-show", fire)];
    if (environment.platform === "linux") {
      revealSubscribers.push((fire) => window.webContents.once("did-finish-load", fire));
    }
    let rendererReady = false;
    let firstRevealComplete = false;
    const revealWhenReady = Effect.gen(function* () {
      if (
        !rendererReady ||
        firstRevealComplete ||
        window.isDestroyed() ||
        (yield* Ref.get(desktopState.quitting))
      )
        return;
      firstRevealComplete = true;
      pendingMainReveals.delete(window);
      window.webContents.setBackgroundThrottling(true);
      if (persistedSettings.mainWindowMaximized) window.maximize();
      yield* electronWindow.reveal(window);
      yield* dismissConnectingSplash;
    });
    pendingMainReveals.set(window, revealWhenReady);
    bindFirstRevealTrigger(revealSubscribers, () => {
      rendererReady = true;
      void runPromise(revealWhenReady);
    });

    // Desktop IPC only answers the main window, so register it before its renderer can call in.
    yield* electronWindow.setMain(window);
    remoteRequestHeaderOwner = window;
    const detachRemoteRequestHeaders = installMainWindowRemoteRequestHeaderPolicy(
      window.webContents.session,
      {
        desktopOrigin: getDesktopOrigin(environment.isDevelopment),
        mainWebContentsId: window.webContents.id,
        pageWebContentsIds,
        clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
        devServerOrigin: Option.getOrUndefined(
          Option.map(environment.devServerUrl, (url) => url.origin),
        ),
        isDevelopment: environment.isDevelopment,
      },
    );
    loadApplication();
    if (environment.isDevelopment) {
      window.webContents.openDevTools({ mode: "detach" });
    }

    window.on("closed", () => {
      closeThreadPopouts();
      // A hidden window would keep the app running.
      runFork(discardPreparedWindows);
      if (!backendHasStarted) mainClosedDuringStartup = true;
      clearDevelopmentLoadRetry();
      clearBoundsPersist();
      if (remoteRequestHeaderOwner === window) {
        remoteRequestHeaderOwner = null;
        detachRemoteRequestHeaders();
      }
      void runPromise(electronWindow.clearMain(Option.some(window)));
    });

    return Option.some(window);
  });

  const createMain = Effect.gen(function* () {
    const window = yield* createWindow();
    if (Option.isSome(window)) {
      mainClosedDuringStartup = false;
      yield* logWindowInfo("main window created");
    }
    return window;
  }).pipe(Effect.withSpan("desktop.window.createMain"));

  const ensureMain = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return Option.none<Electron.BrowserWindow>();
    const existingWindow = yield* electronWindow.main;
    if (Option.isSome(existingWindow)) {
      return existingWindow;
    }
    return yield* createMain;
  }).pipe(mainWindowMutex.withPermits(1), Effect.withSpan("desktop.window.ensureMain"));

  const requireWindow = (window: Option.Option<Electron.BrowserWindow>) =>
    Option.match(window, {
      onNone: () => Effect.interrupt,
      onSome: Effect.succeed,
    });

  const revealOrCreateMain = Effect.gen(function* () {
    const window = yield* ensureMain.pipe(Effect.flatMap(requireWindow));
    yield* revealMain(window);
    return window;
  }).pipe(Effect.withSpan("desktop.window.revealOrCreateMain"));

  const waitingForBackend = Effect.gen(function* () {
    if (yield* Ref.get(backendReadyRef)) return false;
    return (yield* desktopSettings.get).localEnvironmentEnabled;
  });

  const createMainIfBackendReady = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return;
    if (yield* waitingForBackend) return;
    yield* ensureMain;
  }).pipe(Effect.withSpan("desktop.window.createMainIfBackendReady"));

  // The splash reads this on each refresh, so a later message replaces the shown one.
  let splashMessage: SplashMessage = "Connecting to WSL…";
  const showSplash = Effect.fn("desktop.window.showConnectingSplash")(
    function* (message: SplashMessage) {
      if (yield* Ref.get(desktopState.quitting)) return;
      const existingSplash = yield* Ref.get(splashWindowRef);
      if (Option.isSome(existingSplash)) {
        if (message === "Updating background service…") splashMessage = message;
        return;
      }
      const existingWindow = yield* electronWindow.currentMainOrFirst;
      if (Option.isSome(existingWindow)) return;

      const shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
      if (yield* Ref.get(desktopState.quitting)) return;
      const splash = yield* electronWindow.create({
        width: 360,
        height: 220,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        frame: false,
        center: true,
        show: false,
        skipTaskbar: false,
        backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
        title: environment.displayName,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      if (yield* Ref.get(desktopState.quitting)) {
        yield* electronWindow.destroyAll;
        return;
      }
      yield* rendererHistory.register(splash.webContents, { surface: "splash" });
      yield* Ref.set(splashWindowRef, Option.some(splash));
      splashMessage = message;
      let renderedUrl: string | undefined;
      const progressFiber = runFork(
        Effect.gen(function* () {
          if (splash.isDestroyed() || (yield* Ref.get(desktopState.quitting))) return;
          const progress = yield* Ref.get(desktopState.databaseMigrationProgress);
          const url = buildConnectingSplashDataUrl(shouldUseDarkColors, splashMessage, progress);
          if (url === renderedUrl) return;
          const loaded = yield* Effect.promise(() =>
            splash.loadURL(url).then(
              () => true,
              () => false,
            ),
          );
          if (loaded) renderedUrl = url;
        }).pipe(Effect.repeat(Schedule.spaced("1 second"))),
      );
      splash.once("closed", () => {
        runFork(
          Fiber.interrupt(progressFiber).pipe(
            Effect.andThen(Ref.set(splashWindowRef, Option.none())),
          ),
        );
      });
      splash.once("ready-to-show", () => {
        if (!splash.isDestroyed()) {
          splash.show();
        }
      });
      yield* logWindowInfo("connecting splash shown");
    },
    Effect.catch((error) =>
      logWindowWarning("failed to show connecting splash", { message: error.message }),
    ),
  );

  const dispatchRendererEvent = Effect.fn("desktop.window.dispatchRendererEvent")(function* (
    channel: string,
    payload: unknown,
    { reveal = true }: { readonly reveal?: boolean } = {},
  ) {
    if (yield* Ref.get(desktopState.quitting)) return;
    // Only the main renderer loads the app preload that listens on these channels.
    const existingWindow = yield* electronWindow.main;
    if (Option.isNone(existingWindow) && (!reveal || (yield* waitingForBackend))) return;
    const window = Option.isSome(existingWindow) ? existingWindow : yield* ensureMain;
    if (Option.isNone(window) || window.value.isDestroyed()) return;
    const targetWindow = window.value;
    const send = Effect.sync(() => {
      if (targetWindow.isDestroyed()) return;
      if (Option.isNone(existingWindow) && payload === "open-settings") {
        // A new window starts listening only after this load, so its address carries the request.
        const url = `${getDesktopUrl(environment.isDevelopment)}#/settings`;
        void targetWindow.loadURL(url).catch(() => undefined);
        return;
      }
      targetWindow.webContents.send(channel, payload);
    });
    // Send before best-effort reveal; another process may refuse to yield foreground focus.
    const dispatch = reveal
      ? send.pipe(Effect.andThen(revealMain(targetWindow).pipe(Effect.ignoreCause)))
      : send;
    if (targetWindow.webContents.isLoadingMainFrame()) {
      targetWindow.webContents.once("did-finish-load", () => void runPromise(dispatch));
      return;
    }
    yield* dispatch;
  });

  /** What the windows with a page of their own share: place, look, keys and rights. */
  const pageWindow = (page: {
    readonly surface: "settings" | "limits";
    readonly title: () => string;
    readonly size: { readonly width: number; readonly height: number };
    readonly minSize: { readonly width: number; readonly height: number };
    readonly savedBounds: (
      settings: DesktopAppSettings.DesktopSettings,
    ) => DesktopAppSettings.DesktopWindowBounds | null;
    readonly normalizeBounds: (value: unknown) => DesktopAppSettings.DesktopWindowBounds | null;
    readonly persistBounds: (
      bounds: DesktopAppSettings.DesktopWindowBounds,
    ) => Effect.Effect<unknown, DesktopAppSettings.DesktopSettingsWriteError>;
    readonly register: (window: Electron.BrowserWindow) => Effect.Effect<void>;
    readonly onCloseKey?: (window: Electron.BrowserWindow) => void;
  }) => {
    let pendingBoundsSave: Fiber.Fiber<void> | undefined;
    return {
      applicationUrl: getDesktopUrl(environment.isDevelopment),
      initialBounds: Effect.gen(function* () {
        const saved = page.savedBounds(yield* desktopSettings.get);
        const main = yield* electronWindow.main;
        const displays = readDisplayBoundsOrEmpty();
        if (saved !== null && displays.some((display) => windowFitsWithinDisplay(saved, display))) {
          return saved;
        }
        const home = Option.isSome(main)
          ? displayMatching(main.value.getBounds(), readDisplayWorkAreasOrEmpty())
          : undefined;
        const width = Math.min(page.size.width, home?.width ?? Infinity);
        const height = Math.min(page.size.height, home?.height ?? Infinity);
        return home === undefined
          ? { width, height }
          : {
              x: Math.round(home.x + (home.width - width) / 2),
              y: Math.round(home.y + (home.height - height) / 2),
              width,
              height,
            };
      }),
      create: Effect.fnUntraced(function* (
        bounds: Pick<Electron.BrowserWindowConstructorOptions, "x" | "y" | "width" | "height">,
        { prepared }: { readonly prepared: boolean },
      ) {
        shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
        const window = yield* electronWindow.create(
          {
            ...bounds,
            minWidth: page.minSize.width,
            minHeight: page.minSize.height,
            show: false,
            // Painting ahead would tell the page that it is visible, and it would work like one.
            paintWhenInitiallyHidden: !prepared,
            autoHideMenuBar: true,
            backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
            ...getIconOption(yield* assets.iconPaths, environment.platform),
            title: page.title(),
            ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform, lowTitleBar),
            webPreferences: {
              preload: environment.preloadPath,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
          { auxiliary: true },
        );
        if (environment.platform !== "darwin") {
          window.setTitleBarOverlay({ height: PAGE_WINDOW_TITLEBAR_HEIGHT });
        }
        // Desktop IPC answers this window from here on, so its page can start.
        yield* page.register(window);
        const webContentsId = window.webContents.id;
        pageWebContentsIds.add(webContentsId);
        window.on("closed", () => pageWebContentsIds.delete(webContentsId));
        yield* rendererHistory.register(window.webContents, { surface: page.surface });
        const applicationUrl = getDesktopUrl(environment.isDevelopment);
        window.webContents.on("will-navigate", (event, url) => {
          if (isSameOriginRendererNavigation({ applicationUrl, navigationUrl: url })) return;
          event.preventDefault();
          if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
            void runPromise(electronShell.openExternal(url));
          }
        });
        window.webContents.on("before-input-event", (event, input) => {
          const closeKey =
            (environment.platform === "darwin" ? input.meta : input.control) &&
            !input.alt &&
            !input.shift &&
            input.key.toLowerCase() === "w";
          // Without an own answer, Cmd/Ctrl+W reaches the page, which closes the window.
          window.webContents.setIgnoreMenuShortcuts(closeKey);
          if (!closeKey || input.type !== "keyDown" || page.onCloseKey === undefined) return;
          event.preventDefault();
          page.onCloseKey(window);
        });
        window.webContents.on("zoom-changed", (_event, direction) => {
          window.webContents.setZoomLevel(
            window.webContents.getZoomLevel() + (direction === "in" ? 0.5 : -0.5),
          );
        });
        dressAppWindow(window);
        if (environment.platform === "darwin") syncMacosWindowButtons(window);
        return window;
      }),
      saveBounds: (bounds: DesktopAppSettings.DesktopWindowBounds, last: boolean) => {
        const normalized = page.normalizeBounds(bounds);
        if (normalized === null) return;
        if (pendingBoundsSave !== undefined) runFork(Fiber.interrupt(pendingBoundsSave));
        pendingBoundsSave = runFork(
          Effect.sleep(last ? 0 : MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS).pipe(
            Effect.andThen(page.persistBounds(normalized)),
            Effect.asVoid,
            Effect.catch((error) =>
              logWindowWarning("failed to persist window bounds", {
                surface: page.surface,
                message: error.message,
              }),
            ),
          ),
        );
      },
      reveal: (window: Electron.BrowserWindow) => electronWindow.reveal(window),
      onClosed: () => prepareWindows(PREPARE_AFTER_CLOSE_MS),
    };
  };

  const settingsWindow = makeSettingsWindow({
    ...pageWindow({
      surface: "settings",
      title: () => m(msg("Settings")),
      size: SETTINGS_WINDOW_SIZE,
      minSize: SETTINGS_WINDOW_MIN_SIZE,
      savedBounds: (settings) => settings.settingsWindowBounds,
      normalizeBounds: DesktopAppSettings.normalizeMainWindowBounds,
      persistBounds: desktopSettings.setSettingsWindowBounds,
      register: electronWindow.setSettings,
    }),
    isQuitting: () => Effect.runSyncWith(context)(Ref.get(desktopState.quitting)),
  });

  const openSettings = Effect.fn("desktop.window.openSettings")(function* (path?: string) {
    if (yield* Ref.get(desktopState.quitting)) return;
    // Its page waits for the local server like the main window's; before that one, the splash shows.
    if (Option.isNone(yield* electronWindow.main) && (yield* waitingForBackend)) return;
    yield* settingsWindow.open(path);
  });

  const limitsTitle = () => m(msg("Limits"));
  const limitsWindow = makeAppPageWindow({
    ...pageWindow({
      surface: "limits",
      title: limitsTitle,
      size: LIMITS_WINDOW_SIZE,
      minSize: DesktopAppSettings.MIN_LIMITS_WINDOW_SIZE,
      savedBounds: (settings) => settings.limitsWindowBounds,
      normalizeBounds: DesktopAppSettings.normalizeLimitsWindowBounds,
      persistBounds: desktopSettings.setLimitsWindowBounds,
      register: electronWindow.setLimits,
      onCloseKey: (window) => window.close(),
    }),
    path: LIMITS_WINDOW_PATH,
    title: limitsTitle,
  });

  let preparing: Fiber.Fiber<void> | undefined;
  const stopPreparing = Effect.suspend(() => {
    const fiber = preparing;
    preparing = undefined;
    return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
  });
  discardPreparedWindows = Effect.all(
    [stopPreparing, settingsWindow.discardWaiting, limitsWindow.discardWaiting],
    { discard: true },
  );
  const prepareNow = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return;
    // Never without the main window: closing that one must still end the app.
    if (Option.isNone(yield* electronWindow.main) || (yield* waitingForBackend)) return;
    if (!canPrepareWindows(environment.platform)) return;
    yield* settingsWindow.prepare;
    // Many never open the limits window. Whoever did has a place saved for it.
    if ((yield* desktopSettings.get).limitsWindowBounds !== null) yield* limitsWindow.prepare;
  }).pipe(
    Effect.catchCause((cause) => logWindowWarning("failed to prepare a window", { cause })),
    Effect.withSpan("desktop.window.prepareWindows"),
  );
  prepareWindows = (delayMs) => {
    runFork(stopPreparing);
    preparing = runFork(Effect.sleep(delayMs).pipe(Effect.andThen(prepareNow)));
  };

  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  yield* powerMonitor.onSimpleEvent("resume", () => {
    runFork(dispatchRendererEvent(SYSTEM_RESUME_CHANNEL, undefined, { reveal: false }));
  });

  return DesktopWindow.of({
    createMain: createMain.pipe(Effect.flatMap(requireWindow)),
    ensureMain: ensureMain.pipe(Effect.flatMap(requireWindow)),
    revealOrCreateMain,
    prepareCaptureReveal: Effect.gen(function* () {
      const existingWindow = yield* currentMainWindow;
      if (Option.isSome(existingWindow) && !pendingMainReveals.has(existingWindow.value)) {
        yield* electronWindow.prepareReveal(existingWindow.value);
      }
    }),
    activate: Effect.gen(function* () {
      if (yield* Ref.get(desktopState.quitting)) return;
      const existingWindow = yield* currentMainWindow;
      if (Option.isSome(existingWindow)) {
        yield* revealMain(existingWindow.value);
        return;
      }
      if (mainClosedDuringStartup) {
        yield* ensureMain;
        return;
      }
      const backendReady = yield* Ref.get(backendReadyRef);
      if (!backendReady) {
        const splash = yield* Ref.get(splashWindowRef);
        if (Option.isSome(splash)) {
          yield* electronWindow.reveal(splash.value);
          return;
        }
      }
      yield* createMainIfBackendReady;
    }).pipe(Effect.withSpan("desktop.window.activate")),
    createMainIfBackendReady,
    showConnectingSplash: showSplash("Connecting to WSL…"),
    showConnectingServiceSplash: showSplash("Connecting to background service…"),
    showUpdatingServiceSplash: showSplash("Updating background service…"),
    handleBackendReady: Effect.fn("desktop.window.handleBackendReady")(function* (httpBaseUrl) {
      backendHasStarted = true;
      yield* Ref.set(backendReadyRef, true);
      yield* logWindowInfo("backend ready", { source: "http", url: httpBaseUrl.href });
      if (!mainClosedDuringStartup) yield* createMainIfBackendReady;
      prepareWindows(PREPARE_AFTER_START_MS);
    }),
    handleBackendNotReady: Ref.set(backendReadyRef, false).pipe(
      Effect.andThen(Effect.suspend(() => discardPreparedWindows)),
      Effect.withSpan("desktop.window.handleBackendNotReady"),
    ),
    flushMainWindowBounds: Effect.suspend(() => flushMainWindowBounds).pipe(
      Effect.withSpan("desktop.window.flushMainWindowBounds"),
    ),
    dispatchMenuAction: Effect.fn("desktop.window.dispatchMenuAction")(function* (action, options) {
      yield* Effect.annotateCurrentSpan({ action });
      yield* dispatchRendererEvent(MENU_ACTION_CHANNEL, action, options);
    }),
    dispatchSnapShotEvent: Effect.fn("desktop.window.dispatchSnapShotEvent")(function* (event) {
      yield* Effect.annotateCurrentSpan({
        event: event.type,
        captureId: "id" in event ? (event.id ?? null) : null,
      });
      yield* dispatchRendererEvent(SNAP_SHOT_EVENT_CHANNEL, event, {
        reveal: event.type === "started",
      });
    }),
    zoomMain: Effect.fn("desktop.window.zoomMain")(function* (direction) {
      yield* Effect.annotateCurrentSpan({ direction });
      const window = yield* electronWindow.main;
      if (Option.isNone(window) || window.value.isDestroyed()) {
        return;
      }
      yield* zoomWindow(window.value, direction);
    }),
    allowThreadPopout: Effect.fn("desktop.window.allowThreadPopout")(function* (name, bounds) {
      yield* Effect.sync(() => {
        allowedThreadPopouts.set(name, bounds);
      });
    }),
    revealThreadPopout: Effect.fn("desktop.window.revealThreadPopout")(function* (name) {
      const popout = threadPopouts.get(name);
      if (popout && !popout.isDestroyed()) yield* electronWindow.reveal(popout);
    }),
    threadPopout: Effect.fn("desktop.window.threadPopout")(function* (name) {
      const popout = yield* Effect.sync(() => threadPopouts.get(name));
      return Option.filter(Option.fromNullishOr(popout), (open) => !open.isDestroyed());
    }),
    openSettings,
    openLimits: Effect.fn("desktop.window.openLimits")(function* () {
      if (yield* Ref.get(desktopState.quitting)) return;
      if (Option.isNone(yield* electronWindow.main) && (yield* waitingForBackend)) return;
      yield* limitsWindow.open();
    }),
    fitLimits: Effect.fn("desktop.window.fitLimits")(function* (pageHeight) {
      yield* Effect.sync(() => {
        const window = limitsWindow.live();
        if (window === null || window.isMaximized() || window.isFullScreen()) return;
        const bounds = window.getBounds();
        const screen = displayMatching(bounds, readDisplayWorkAreasOrEmpty());
        if (screen === undefined) return;
        const height = pageHeight * window.webContents.getZoomFactor();
        limitsWindow.place(fittedLimitsBounds(bounds, height, screen));
      });
    }),
    ownPageReady: Effect.fn("desktop.window.ownPageReady")(function* (webContentsId) {
      yield* settingsWindow.pageReady(webContentsId);
      yield* limitsWindow.pageReady(webContentsId);
    }),
    setSettingsUnsaved: settingsWindow.setUnsaved,
    answerSettingsClose: settingsWindow.answerClose,
    confirmSettingsClose: settingsWindow.confirmClose,
    runMainContentsCommand: Effect.fn("desktop.window.runMainContentsCommand")(function* (command) {
      yield* Effect.annotateCurrentSpan({ command });
      // A focused OAuth popup must not receive the app's Reload command.
      const window = yield* electronWindow.main;
      if (Option.isNone(window) || window.value.isDestroyed()) return;
      const webContents = window.value.webContents;
      if (command === "reload") webContents.reload();
      else if (command === "forceReload") webContents.reloadIgnoringCache();
      else webContents.toggleDevTools();
    }),
    syncAppearance: Effect.gen(function* () {
      yield* readLayout;
      shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
      yield* electronWindow.syncAllAppearance((window, { titleBarOverlay }) =>
        syncWindowAppearance(
          window,
          titleBarOverlay,
          shouldUseDarkColors,
          environment.platform,
          lowTitleBar,
        ),
      );
      if (environment.platform !== "darwin") {
        for (const window of [yield* electronWindow.settings, yield* electronWindow.limits]) {
          if (Option.isSome(window)) {
            window.value.setTitleBarOverlay({ height: PAGE_WINDOW_TITLEBAR_HEIGHT });
          }
        }
      }
      // Chromium makes a pop-out's window, so ElectronWindow does not know it has an overlay.
      for (const popout of threadPopouts.values()) {
        yield* syncWindowAppearance(
          popout,
          true,
          shouldUseDarkColors,
          environment.platform,
          lowTitleBar,
        );
      }
    }).pipe(Effect.withSpan("desktop.window.syncAppearance")),
  });
});

export const layer = Layer.effect(DesktopWindow, make);
