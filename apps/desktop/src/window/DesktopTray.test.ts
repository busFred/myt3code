import type { DesktopCloseWindowBehavior } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { vi } from "vite-plus/test";

const trays = vi.hoisted(() => ({
  open: [] as Array<{ icon: unknown }>,
  created: 0,
  broken: false,
}));
vi.mock("electron", () => ({
  webContents: { getAllWebContents: vi.fn(() => []) },
  Menu: { buildFromTemplate: (template: unknown) => template },
  nativeImage: {
    createFromPath: (path: string) => ({ resize: () => ({ isEmpty: () => false, path }) }),
  },
  Tray: class {
    readonly icon: unknown;
    constructor(icon: unknown) {
      if (trays.broken) throw new Error("no tray");
      this.icon = icon;
      trays.open.push(this);
      trays.created += 1;
    }
    setToolTip() {}
    setContextMenu() {}
    on() {}
    destroy() {
      trays.open.splice(trays.open.indexOf(this), 1);
    }
  },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/home/alice",
  platform: "linux",
  processArch: "x64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

function harness(input: {
  readonly platform?: "linux" | "darwin";
  readonly closeWindowBehavior: DesktopCloseWindowBehavior;
  readonly keepRunningInTray?: boolean;
  readonly movesCloseToTray?: boolean;
}) {
  const recorded = {
    activations: 0,
    client: { ...DEFAULT_CLIENT_SETTINGS, keepRunningInTray: input.keepRunningInTray === true },
    clientWriteFails: false,
  };
  const layer = DesktopTray.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(DesktopWindow.DesktopWindow)({
          activate: Effect.sync(() => void (recorded.activations += 1)),
        }),
        Layer.mock(ElectronWindow.ElectronWindow)({
          currentMainOrFirst: Effect.succeedSome({
            isDestroyed: () => false,
            isVisible: () => false,
          } as Electron.BrowserWindow),
          sendAll: () => Effect.void,
        }),
        Layer.mock(ElectronApp.ElectronApp)({}),
        Layer.mock(DesktopClientSettings.DesktopClientSettings)({
          get: Effect.sync(() => Option.some(recorded.client)),
          set: (settings) =>
            recorded.clientWriteFails
              ? Effect.fail(
                  new DesktopClientSettings.DesktopClientSettingsWriteError({
                    operation: "write-file",
                    path: "/home/alice/client-settings.json",
                    cause: new Error("disk full"),
                  }),
                )
              : Effect.sync(() => void (recorded.client = settings)),
        }),
        Layer.succeed(DesktopAssets.DesktopAssets, {
          iconPaths: Effect.succeed({
            ico: Option.some("/icons/icon.ico"),
            icns: Option.none(),
            png: Option.some("/icons/icon.png"),
          }),
          resolveResourcePath: () => Effect.succeedNone,
        }),
        DesktopState.layer,
        DesktopAppSettings.layerTest({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          closeWindowBehavior: input.closeWindowBehavior,
          movesCloseToTray: input.movesCloseToTray === true,
        }),
        DesktopEnvironment.layer({
          ...environmentInput,
          platform: input.platform ?? "linux",
        }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({})))),
      ),
    ),
  );
  return { recorded, layer };
}

const trayState = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  return {
    icons: trays.open.length,
    trayActive: yield* Ref.get(state.trayActive),
    closeToTray: yield* Ref.get(state.closeToTray),
  };
});

describe("DesktopTray", () => {
  beforeEach(() => {
    trays.open.length = 0;
    trays.created = 0;
    trays.broken = false;
  });

  it.effect.each([
    { closeWindowBehavior: "app-only", keepRunningInTray: true, icons: 1, closeToTray: true },
    // The question offers to keep running, which needs the icon that brings the window back.
    { closeWindowBehavior: "ask", keepRunningInTray: false, icons: 1, closeToTray: false },
    { closeWindowBehavior: "app-only", keepRunningInTray: false, icons: 0, closeToTray: false },
    {
      platform: "darwin",
      closeWindowBehavior: "ask",
      keepRunningInTray: true,
      icons: 0,
      closeToTray: false,
    },
  ] as const)(
    "has an icon while the app can go on without its window: $closeWindowBehavior, $keepRunningInTray, $platform",
    ({ icons, closeToTray, ...input }) => {
      const { layer } = harness(input);
      return Effect.gen(function* () {
        yield* (yield* DesktopTray.DesktopTray).initialize;
        assert.deepEqual(yield* trayState, { icons, trayActive: icons === 1, closeToTray });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("shows the hidden window when the last reason for the icon is turned off", () => {
    const { recorded, layer } = harness({
      closeWindowBehavior: "app-only",
      keepRunningInTray: true,
    });
    return Effect.gen(function* () {
      const tray = yield* DesktopTray.DesktopTray;
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* tray.initialize;
      yield* settings.setCloseWindowBehavior("ask");
      yield* tray.configure(false);
      assert.deepEqual(yield* trayState, { icons: 1, trayActive: true, closeToTray: false });
      assert.equal(trays.created, 1);

      yield* settings.setCloseWindowBehavior("app-only");
      yield* tray.sync;
      assert.deepEqual(yield* trayState, { icons: 0, trayActive: false, closeToTray: false });
      assert.equal(recorded.activations, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps closing the window quitting when the native tray fails", () => {
    trays.broken = true;
    const { layer } = harness({ closeWindowBehavior: "ask", keepRunningInTray: true });
    return Effect.gen(function* () {
      yield* (yield* DesktopTray.DesktopTray).initialize;
      assert.deepEqual(yield* trayState, { icons: 0, trayActive: false, closeToTray: false });
    }).pipe(Effect.provide(layer));
  });

  it.effect("carries over the choice to keep running that an earlier version saved", () => {
    const { recorded, layer } = harness({ closeWindowBehavior: "ask", movesCloseToTray: true });
    return Effect.gen(function* () {
      const tray = yield* DesktopTray.DesktopTray;
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      recorded.clientWriteFails = true;
      yield* tray.initialize;
      assert.isTrue((yield* settings.get).movesCloseToTray);

      recorded.clientWriteFails = false;
      yield* tray.initialize;
      assert.isTrue(recorded.client.keepRunningInTray);
      assert.isFalse((yield* settings.get).movesCloseToTray);
      assert.deepEqual(yield* trayState, { icons: 1, trayActive: true, closeToTray: true });
    }).pipe(Effect.provide(layer));
  });
});
