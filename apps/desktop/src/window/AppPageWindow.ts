import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import type * as Electron from "electron";

import { WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";
import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";
import { settledWindowBounds } from "./settledWindowBounds.ts";

type InitialBounds = Pick<DesktopWindowBounds, "width" | "height"> & Partial<DesktopWindowBounds>;

export interface AppPageWindowInput<E, R> {
  readonly applicationUrl: string;
  /** The page it opens without a place asked for. */
  readonly path: string;
  /** Its name until the page gives one. */
  readonly title: () => string;
  readonly create: (bounds: InitialBounds) => Effect.Effect<Electron.BrowserWindow, E, R>;
  /** Where to open it: its saved place when that is still on a screen. */
  readonly initialBounds: Effect.Effect<InitialBounds>;
  /** `last` when the window closes, so there is nothing to wait for. */
  readonly saveBounds: (bounds: DesktopWindowBounds, last: boolean) => void;
  readonly reveal: (window: Electron.BrowserWindow) => Effect.Effect<void>;
}

export function onFullscreenChange(
  window: Electron.BrowserWindow,
  listener: (fullscreen: boolean) => void,
) {
  window.on("enter-full-screen", () => listener(true));
  window.on("leave-full-screen", () => listener(false));
}

/**
 * One window at most that loads a page of the app in web contents of its own, so it does not
 * depend on the main window: that one can reload, sleep or hide.
 */
export function makeAppPageWindow<E, R>(
  input: AppPageWindowInput<E, R> & {
    /** The open window is asked for again, maybe at a place in it. */
    readonly onReopen?: (window: Electron.BrowserWindow, path: string | undefined) => void;
    readonly onCreate?: (window: Electron.BrowserWindow) => void;
  },
) {
  let current: Electron.BrowserWindow | null = null;
  let opening: Deferred.Deferred<void> | null = null;
  let given: Partial<DesktopWindowBounds> = {};

  const live = () => (current !== null && !current.isDestroyed() ? current : null);

  const watch = (window: Electron.BrowserWindow) => {
    const save = (last: boolean) => {
      if (window.isDestroyed() || window.isMinimized()) return;
      const { x, y, width, height } = settledWindowBounds(
        window.isMaximized() || window.isFullScreen()
          ? window.getNormalBounds()
          : window.getBounds(),
        given,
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
    onFullscreenChange(window, (fullscreen) => {
      window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, fullscreen);
    });
    window.on("move", () => save(false));
    window.on("resize", () => save(false));
    window.on("close", () => save(true));
    window.on("closed", () => {
      if (current === window) current = null;
    });
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(input.title());
    });
  };

  const open = Effect.fn("desktop.appPageWindow.open")(function* (path?: string) {
    if (opening !== null) yield* Deferred.await(opening);
    const existing = live();
    if (existing !== null) {
      input.onReopen?.(existing, path);
      yield* input.reveal(existing);
      return;
    }
    const done = yield* Deferred.make<void>();
    opening = done;
    yield* Effect.gen(function* () {
      const bounds = yield* input.initialBounds;
      const window = yield* input.create(bounds);
      current = window;
      given = bounds;
      // A new window comes back a little larger than asked at a display scale like 125 %.
      if (bounds.x !== undefined && bounds.y !== undefined) {
        window.setBounds({ ...bounds, x: bounds.x, y: bounds.y });
      }
      watch(window);
      input.onCreate?.(window);
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
      });
      void window.loadURL(`${input.applicationUrl}#${path ?? input.path}`).catch(() => undefined);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          opening = null;
          return Deferred.succeed(done, undefined);
        }),
      ),
    );
  });

  return {
    open,
    live,
    /** Moves the window as the app does, not the user: what it was given is what gets saved. */
    place: (bounds: DesktopWindowBounds) => {
      given = bounds;
      live()?.setBounds(bounds);
    },
  };
}
