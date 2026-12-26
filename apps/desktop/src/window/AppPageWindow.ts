import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type * as Electron from "electron";

import { WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";
import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";
import { waitingWindows } from "./preparedWindows.ts";
import { settledWindowBounds } from "./settledWindowBounds.ts";

/** The page answers sooner; a stuck one must not hold the window back. */
const PLACE_SHOWN_TIMEOUT_MS = 250;
/** A page that is not there by then, such as one that has to sign in, is no use as a waiting one. */
const PREPARE_TIMEOUT_MS = 60_000;

type InitialBounds = Pick<DesktopWindowBounds, "width" | "height"> & Partial<DesktopWindowBounds>;

export interface AppPageWindowInput<E, R> {
  readonly applicationUrl: string;
  /** The page it opens without a place asked for. */
  readonly path: string;
  /** Its name until the page gives one. */
  readonly title: () => string;
  readonly create: (
    bounds: InitialBounds,
    /** A prepared window is made hidden, and its page knows that nobody looks at it. */
    options: { readonly prepared: boolean },
  ) => Effect.Effect<Electron.BrowserWindow, E, R>;
  /** Where to open it: its saved place when that is still on a screen. */
  readonly initialBounds: Effect.Effect<InitialBounds>;
  /** `last` when the window closes, so there is nothing to wait for. */
  readonly saveBounds: (bounds: DesktopWindowBounds, last: boolean) => void;
  readonly reveal: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  /** The user's window is gone, and its place is free for a prepared one. */
  readonly onClosed?: () => void;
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
 *
 * Loading the app takes a while, so the next window can be prepared: a new one that waits hidden,
 * never a used one, so nothing of the last visit has to be undone.
 */
export function makeAppPageWindow<E, R>(
  input: AppPageWindowInput<E, R> & {
    /** Takes a page that is loaded to another place in it. */
    readonly navigate?: (window: Electron.BrowserWindow, path: string) => void;
    readonly onCreate?: (window: Electron.BrowserWindow) => void;
  },
) {
  let current: Electron.BrowserWindow | null = null;
  let waiting: Electron.BrowserWindow | null = null;
  /** The window whose page has shown a place. Until then it cannot be told to go to another. */
  let ready: Electron.BrowserWindow | null = null;
  let placeShown: Deferred.Deferred<void> | null = null;
  const oneAtATime = Semaphore.makeUnsafe(1);
  let given: Partial<DesktopWindowBounds> = {};

  const live = () => (current !== null && !current.isDestroyed() ? current : null);

  const watch = (window: Electron.BrowserWindow) => {
    const save = (last: boolean) => {
      if (window !== current || window.isDestroyed() || window.isMinimized()) return;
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
      if (ready === window) ready = null;
      if (waiting === window) waiting = null;
      if (current !== window) return;
      current = null;
      input.onClosed?.();
    });
    // A reloading page hears nothing until it shows a place again.
    window.webContents.on("did-navigate", () => {
      if (ready === window) ready = null;
    });
    const giveUp = () => {
      if (waiting === window) window.destroy();
    };
    window.webContents.on("render-process-gone", giveUp);
    window.webContents.on("did-fail-load", (_event, _code, _text, _url, isMainFrame) => {
      if (isMainFrame) giveUp();
    });
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(input.title());
    });
  };

  const urlOf = (path: string) => `${input.applicationUrl}#${path}`;

  const build = Effect.fnUntraced(function* (path: string, prepared: boolean) {
    const bounds = yield* input.initialBounds;
    const window = yield* input.create(bounds, { prepared });
    if (prepared) {
      waiting = window;
      waitingWindows.add(window);
    } else {
      current = window;
      given = bounds;
    }
    // A new window comes back a little larger than asked at a display scale like 125 %.
    if (bounds.x !== undefined && bounds.y !== undefined) {
      window.setBounds({ ...bounds, x: bounds.x, y: bounds.y });
    }
    watch(window);
    input.onCreate?.(window);
    if (!prepared) {
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
      });
    }
    void window.loadURL(urlOf(path)).catch(() => undefined);
    return window;
  });

  const goTo = (window: Electron.BrowserWindow, path: string) => {
    if (ready === window) input.navigate?.(window, path);
    // Only the part after "#" differs, so what has loaded of the page stays.
    else void window.loadURL(urlOf(path)).catch(() => undefined);
  };

  /** Hands the waiting window to the user, as a new one in the place of the last one. */
  const takeWaiting = Effect.fnUntraced(function* (
    window: Electron.BrowserWindow,
    path: string | undefined,
  ) {
    const bounds = yield* input.initialBounds;
    waiting = null;
    waitingWindows.delete(window);
    current = window;
    given = bounds;
    window.setBounds(bounds);
    if (path !== undefined) {
      const shown = yield* Deferred.make<void>();
      placeShown = shown;
      goTo(window, path);
      // Showing it before that would flash the page it waited on.
      if (ready === window) {
        yield* Deferred.await(shown).pipe(
          Effect.timeoutOption(PLACE_SHOWN_TIMEOUT_MS),
          Effect.asVoid,
        );
      }
      placeShown = null;
    }
    yield* input.reveal(window);
  });

  const openNow = Effect.fn("desktop.appPageWindow.open")(function* (path: string | undefined) {
    const existing = live();
    if (existing !== null) {
      if (path !== undefined) goTo(existing, path);
      yield* input.reveal(existing);
      return;
    }
    if (waiting !== null && !waiting.isDestroyed()) return yield* takeWaiting(waiting, path);
    yield* build(path ?? input.path, false);
  });
  const open = (path?: string) => openNow(path).pipe(oneAtATime.withPermits(1));

  const discardWaiting = Effect.sync(() => {
    if (waiting !== null && !waiting.isDestroyed()) waiting.destroy();
  });

  /** Makes the next window, hidden, unless there is one. */
  const prepare = Effect.gen(function* () {
    if (live() !== null || waiting !== null) return;
    const window = yield* build(input.path, true);
    yield* Effect.sleep(PREPARE_TIMEOUT_MS).pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (waiting === window && ready !== window) window.destroy();
        }),
      ),
      Effect.forkDetach,
    );
  }).pipe(oneAtATime.withPermits(1), Effect.withSpan("desktop.appPageWindow.prepare"));

  return {
    open,
    prepare,
    discardWaiting,
    /** The window the user has open; a waiting one is none. */
    live,
    /** The page with this id shows the place it was asked for. */
    pageReady: (webContentsId: number) =>
      Effect.suspend(() => {
        const window = [current, waiting].find(
          (each) => each !== null && !each.isDestroyed() && each.webContents.id === webContentsId,
        );
        if (window === undefined || window === null) return Effect.void;
        ready = window;
        return placeShown === null ? Effect.void : Deferred.succeed(placeShown, undefined);
      }).pipe(Effect.asVoid),
    /** Moves the window as the app does, not the user: what it was given is what gets saved. */
    place: (bounds: DesktopWindowBounds) => {
      given = bounds;
      live()?.setBounds(bounds);
    },
  };
}
