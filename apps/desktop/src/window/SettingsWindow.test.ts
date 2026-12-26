import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Electron from "electron";
import * as NodeEvents from "node:events";

import {
  SETTINGS_WINDOW_CLOSE_CHANNEL,
  SETTINGS_WINDOW_NAVIGATE_CHANNEL,
} from "../ipc/channels.ts";
import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";
import { makeSettingsWindow, settingsWindowPath } from "./SettingsWindow.ts";

class FakeWindow extends NodeEvents.EventEmitter {
  destroyed = false;
  readonly sent: string[] = [];
  readonly webContents = Object.assign(new NodeEvents.EventEmitter(), {
    id: 7,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
    send: (channel: string) => void this.sent.push(channel),
  });
  isDestroyed = () => this.destroyed;
  isMinimized = () => false;
  isMaximized = () => false;
  isFullScreen = () => false;
  // As at a display scale of 125 %: a little larger than it was given.
  getBounds = () => ({ x: 99, y: 50, width: 1002, height: 761 });
  setBounds = () => {};
  show = () => {};
  loadURL = () => Promise.resolve();
  destroy = () => {
    this.destroyed = true;
    this.emit("closed");
  };
  /** Closes as the title bar button does, and tells whether the window went. */
  close = () => {
    let prevented = false;
    this.emit("close", { preventDefault: () => (prevented = true) });
    if (!prevented) this.destroy();
    return !prevented;
  };
}

const openWindow = Effect.fnUntraced(function* () {
  const window = new FakeWindow();
  const saved: DesktopWindowBounds[] = [];
  const settings = makeSettingsWindow({
    applicationUrl: "t3code://app/",
    initialBounds: Effect.succeed({ x: 100, y: 50, width: 1000, height: 760 }),
    create: () => Effect.succeed(window as unknown as Electron.BrowserWindow),
    saveBounds: (bounds) => void saved.push(bounds),
    reveal: () => Effect.void,
    isQuitting: () => false,
  });
  yield* settings.open();
  return { window, settings, saved };
});

describe("SettingsWindow", () => {
  it.effect("closes at once without unsaved edits", () =>
    Effect.gen(function* () {
      const { window, settings } = yield* openWindow();
      assert.isTrue(yield* settings.confirmClose);
      assert.isTrue(window.close());
      assert.deepEqual(window.sent, []);
    }),
  );

  it.effect("saves the size it was opened with, not what the window reads back", () =>
    Effect.gen(function* () {
      const { window, saved } = yield* openWindow();
      window.close();
      assert.deepEqual(saved, [{ x: 100, y: 50, width: 1000, height: 760 }]);
    }),
  );

  it.effect("keeps the window and the app open when the user cancels", () =>
    Effect.gen(function* () {
      const { window, settings } = yield* openWindow();
      yield* settings.setUnsaved(true);
      assert.isFalse(window.close());
      const quit = yield* Effect.forkChild(settings.confirmClose, { startImmediately: true });
      assert.deepEqual(window.sent, [SETTINGS_WINDOW_CLOSE_CHANNEL]);

      yield* settings.answerClose(false);
      assert.isFalse(yield* Fiber.join(quit));
      assert.isFalse(window.destroyed);

      // The next attempt asks again.
      assert.isFalse(window.close());
      assert.lengthOf(window.sent, 2);
    }),
  );

  it.effect("lets a quit go on once the edits are saved or dropped", () =>
    Effect.gen(function* () {
      const { settings } = yield* openWindow();
      yield* settings.setUnsaved(true);
      const quit = yield* Effect.forkChild(settings.confirmClose, { startImmediately: true });
      yield* settings.answerClose(true);
      assert.isTrue(yield* Fiber.join(quit));
      assert.isTrue(yield* settings.confirmClose);
    }),
  );

  it.effect(
    "a prepared window is not open until it is asked for, and then goes to that place",
    () =>
      Effect.gen(function* () {
        const window = new FakeWindow();
        const revealed: unknown[] = [];
        const saved: DesktopWindowBounds[] = [];
        const settings = makeSettingsWindow({
          applicationUrl: "t3code://app/",
          initialBounds: Effect.succeed({ x: 100, y: 50, width: 1000, height: 760 }),
          create: () => Effect.succeed(window as unknown as Electron.BrowserWindow),
          saveBounds: (bounds) => void saved.push(bounds),
          reveal: (shown) => Effect.sync(() => void revealed.push(shown)),
          isQuitting: () => false,
        });
        yield* settings.prepare;
        window.emit("resize");
        assert.deepEqual([revealed, saved], [[], []]);
        yield* settings.pageReady(window.webContents.id);

        const opening = yield* Effect.forkChild(settings.open("/settings-window/look-chat"), {
          startImmediately: true,
        });
        assert.deepEqual(window.sent, [SETTINGS_WINDOW_NAVIGATE_CHANNEL]);
        assert.deepEqual(revealed, []);
        yield* settings.pageReady(window.webContents.id);
        yield* Fiber.join(opening);
        assert.deepEqual(revealed, [window]);

        // Open now, so a restart of the server no longer takes it away.
        yield* settings.discardWaiting;
        assert.isFalse(window.destroyed);
      }),
  );

  it("opens only the app's settings places", () => {
    assert.equal(
      settingsWindowPath("/settings-window/look-chat?screen=a#b"),
      "/settings-window/look-chat?screen=a#b",
    );
    for (const path of [
      "https://example.com/settings-window/x",
      "//evil/settings-window",
      "/",
      "/settings-windowx",
    ]) {
      assert.isUndefined(settingsWindowPath(path));
    }
  });
});
