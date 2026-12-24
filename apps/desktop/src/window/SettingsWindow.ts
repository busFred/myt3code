import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import type * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import {
  SETTINGS_WINDOW_CLOSE_CHANNEL,
  SETTINGS_WINDOW_NAVIGATE_CHANNEL,
} from "../ipc/channels.ts";
import { makeAppPageWindow, type AppPageWindowInput } from "./AppPageWindow.ts";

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

export interface SettingsWindowInput<E, R> extends Omit<
  AppPageWindowInput<E, R>,
  "path" | "title"
> {
  readonly isQuitting: () => boolean;
}

/** The one settings window, with the question about unsaved edits before it goes. */
export function makeSettingsWindow<E, R>(input: SettingsWindowInput<E, R>) {
  let unsaved = false;
  let asking: Deferred.Deferred<boolean> | null = null;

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
    const window = page.live();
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

  const page = makeAppPageWindow({
    ...input,
    path: SETTINGS_WINDOW_PATH,
    title: () => m(msg("Settings")),
    onReopen: (window, path) => {
      if (path !== undefined) navigate(window, path);
    },
    onCreate: (window) => {
      window.on("close", (event) => {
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
      window.on("closed", forget);
    },
  });

  return {
    open: (requested?: string) => page.open(settingsWindowPath(requested)),
    confirmClose,
    setUnsaved: (next: boolean) =>
      Effect.sync(() => {
        unsaved = next;
      }),
    answerClose: settle,
  };
}
