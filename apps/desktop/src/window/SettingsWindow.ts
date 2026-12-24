import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import {
  SETTINGS_WINDOW_CLOSE_CHANNEL,
  SETTINGS_WINDOW_NAVIGATE_CHANNEL,
} from "../ipc/channels.ts";
import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";
import { settledWindowBounds } from "./settledWindowBounds.ts";

export const SETTINGS_WINDOW_SIZE = { width: 1000, height: 760 } as const;
export const SETTINGS_WINDOW_MIN_SIZE = { width: 480, height: 400 } as const;
const SETTINGS_WINDOW_PATH = "/settings-window";

/** The app's own settings places only; anything else opens the window where it was. */
export function settingsWindowPath(requested: string | undefined): string | undefined {
  if (requested === undefined) return undefined;
  const base = "t3code://app";
  const url = URL.parse(requested, base);
  if (url === null || !requested.startsWith("/") || url.host !== "app") return undefined;
  return url.pathname === SETTINGS_WINDOW_PATH ||
    url.pathname.startsWith(`${SETTINGS_WINDOW_PATH}/`)
    ? `${url.pathname}${url.search}${url.hash}`
    : undefined;
}

export interface SettingsWindowInput<E, R> {
  readonly applicationUrl: string;
  readonly create: (bounds: {
    readonly x?: number;
    readonly y?: number;
    readonly width: number;
    readonly height: number;
  }) => Effect.Effect<Electron.BrowserWindow, E, R>;
  /** Where to open it: its saved place when that is still on a screen. */
  readonly initialBounds: Effect.Effect<{
    readonly x?: number;
    readonly y?: number;
    readonly width: number;
    readonly height: number;
  }>;
  /** `last` when the window closes, so there is nothing to wait for. */
  readonly saveBounds: (bounds: DesktopWindowBounds, last: boolean) => void;
  readonly reveal: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  readonly isQuitting: () => boolean;
}

/**
 * The one settings window. It loads the app's own page in web contents of its own, so it does
 * not depend on the main window: that one can reload, sleep or hide.
 */
export function makeSettingsWindow<E, R>(input: SettingsWindowInput<E, R>) {
  let current: Electron.BrowserWindow | null = null;
  let opening: Deferred.Deferred<void> | null = null;
  let unsaved = false;
  let asking: Deferred.Deferred<boolean> | null = null;

  const live = () => (current !== null && !current.isDestroyed() ? current : null);

  const navigate = (window: Electron.BrowserWindow, path: string) => {
    const send = () => {
      if (!window.isDestroyed()) window.webContents.send(SETTINGS_WINDOW_NAVIGATE_CHANNEL, path);
    };
    if (window.webContents.isLoadingMainFrame()) window.webContents.once("did-finish-load", send);
    else send();
  };

  /**
   * Whether the window may go. With unsaved edits its page asks "Save, Don't save, Cancel"; the
   * app then waits for that answer, also when it was asked already.
   */
  const confirmClose = Effect.gen(function* () {
    const window = live();
    if (window === null || !unsaved || window.webContents.isCrashed()) return true;
    if (asking === null) {
      asking = yield* Deferred.make<boolean>();
      window.webContents.send(SETTINGS_WINDOW_CLOSE_CHANNEL);
    }
    const answer = asking;
    yield* input.reveal(window);
    return yield* Deferred.await(answer);
  });

  const settle = (proceed: boolean) =>
    Effect.suspend(() => {
      const answer = asking;
      asking = null;
      if (proceed) unsaved = false;
      return answer === null ? Effect.void : Deferred.succeed(answer, proceed);
    }).pipe(Effect.asVoid);

  const open = Effect.fn("desktop.settingsWindow.open")(function* (requested?: string) {
    const path = settingsWindowPath(requested);
    if (opening !== null) yield* Deferred.await(opening);
    const existing = live();
    if (existing !== null) {
      if (path !== undefined) navigate(existing, path);
      yield* input.reveal(existing);
      return;
    }
    const done = yield* Deferred.make<void>();
    opening = done;
    yield* Effect.gen(function* () {
      const bounds = yield* input.initialBounds;
      const window = yield* input.create(bounds);
      current = window;
      // A new window comes back a little larger than asked at a display scale like 125 %.
      if (bounds.x !== undefined && bounds.y !== undefined) {
        window.setBounds({ ...bounds, x: bounds.x, y: bounds.y });
      }
      watch(window, bounds);
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
      });
      void window
        .loadURL(`${input.applicationUrl}#${path ?? SETTINGS_WINDOW_PATH}`)
        .catch(() => undefined);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          opening = null;
          return Deferred.succeed(done, undefined);
        }),
      ),
    );
  });

  const watch = (window: Electron.BrowserWindow, opened: Partial<DesktopWindowBounds>) => {
    const save = (last: boolean) => {
      if (window.isDestroyed() || window.isMinimized()) return;
      const { x, y, width, height } = settledWindowBounds(
        window.isMaximized() || window.isFullScreen()
          ? window.getNormalBounds()
          : window.getBounds(),
        opened,
      );
      input.saveBounds(
        {
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        },
        last,
      );
    };
    window.on("move", () => save(false));
    window.on("resize", () => save(false));
    window.on("close", (event) => {
      save(true);
      if (!unsaved || input.isQuitting() || window.webContents.isCrashed()) return;
      event.preventDefault();
      void Effect.runPromise(confirmClose).then((proceed) => {
        // Not `close`: the page still refuses to unload while its last save settles.
        if (proceed && !window.isDestroyed()) window.destroy();
      });
    });
    // A reloaded or crashed page has no edits left and answers no question.
    const forget = () => {
      unsaved = false;
      void Effect.runPromise(settle(true));
    };
    window.webContents.on("did-navigate", forget);
    window.webContents.on("render-process-gone", forget);
    window.on("closed", () => {
      if (current === window) current = null;
      forget();
    });
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(m(msg("Settings")));
    });
  };

  return {
    open,
    window: Effect.sync(() => Option.fromNullishOr(live())),
    confirmClose,
    setUnsaved: (next: boolean) =>
      Effect.sync(() => {
        unsaved = next;
      }),
    answerClose: settle,
  };
}
