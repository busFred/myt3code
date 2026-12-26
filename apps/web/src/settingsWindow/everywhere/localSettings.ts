import { DesktopCloseWindowBehaviorSchema } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import { HIDDEN_NAVIGATION_ENTRIES_STORAGE_KEY } from "~/hooks/useHiddenNavigationEntries";
import { subscribeLocalStorageKey, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import {
  DEFAULT_RESIZE_IMAGE_ATTACHMENTS,
  readResizeImageAttachments,
  RESIZE_IMAGE_ATTACHMENTS_KEY,
} from "~/hooks/useResizeImageAttachments";
import {
  getClientSettings,
  persistClientSettingsPatch,
  shareableLocalSettings,
  subscribeClientSettings,
} from "~/hooks/useSettings";
import { subscribeTheme } from "~/hooks/useTheme";
import {
  chooseRawAudio,
  chooseTranscriptCleanup,
  CLEANUP_KEY,
  RAW_AUDIO_KEY,
  readCleanupGrant,
  readRawAudioChoice,
} from "~/speech/voiceConsent";

type Json = Schema.Json;

/** An app setting kept outside its settings file. */
interface LocalSetting {
  /** Undefined where this app has no such setting. */
  readonly read: () => Json | undefined;
  /** What T3 Code starts with; left out where there is no single answer. */
  readonly standard?: Json;
  readonly apply: (value: Json) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

const storageKey = (key: string) => (listener: () => void) =>
  subscribeLocalStorageKey(key, listener);
const isCloseWindowBehavior = Schema.is(DesktopCloseWindowBehaviorSchema);

const savedByAppListeners = new Set<() => void>();
let stopHearingApp: (() => void) | undefined;

/** Every row of the window listens, and the desktop app hears them as one. */
function subscribeSavedByApp(listener: () => void): () => void {
  savedByAppListeners.add(listener);
  stopHearingApp ??= window.desktopBridge?.onClientSettingsSaved?.(() => {
    for (const hear of savedByAppListeners) hear();
  });
  return () => {
    savedByAppListeners.delete(listener);
    if (savedByAppListeners.size > 0) return;
    stopHearingApp?.();
    stopHearingApp = undefined;
  };
}

const LOCAL_SETTINGS = {
  theme: {
    read: () => shareableLocalSettings.theme.read() as Json,
    apply: shareableLocalSettings.theme.apply,
    subscribe: subscribeTheme,
  },
  appearanceMode: {
    standard: "system",
    read: shareableLocalSettings.appearanceMode.read,
    apply: shareableLocalSettings.appearanceMode.apply,
    subscribe: subscribeTheme,
  },
  hiddenNavigationEntries: {
    standard: [],
    read: () => shareableLocalSettings.hiddenNavigationEntries.read() as Json,
    apply: shareableLocalSettings.hiddenNavigationEntries.apply,
    subscribe: storageKey(HIDDEN_NAVIGATION_ENTRIES_STORAGE_KEY),
  },
  typographyAdvanced: {
    standard: false,
    read: shareableLocalSettings.typographyAdvanced.read,
    apply: shareableLocalSettings.typographyAdvanced.apply,
    subscribe: storageKey(TYPOGRAPHY_ADVANCED_STORAGE_KEY),
  },
  resizeImageAttachments: {
    standard: DEFAULT_RESIZE_IMAGE_ATTACHMENTS,
    read: readResizeImageAttachments,
    apply: (value) => {
      if (typeof value !== "boolean") return;
      writeLocalStorageValue(
        RESIZE_IMAGE_ATTACHMENTS_KEY,
        value,
        DEFAULT_RESIZE_IMAGE_ATTACHMENTS,
        Schema.Boolean,
      );
    },
    subscribe: storageKey(RESIZE_IMAGE_ATTACHMENTS_KEY),
  },
  voiceRawAudio: {
    standard: false,
    read: () => readRawAudioChoice() ?? false,
    apply: (value) => {
      if (typeof value === "boolean") chooseRawAudio(value);
    },
    subscribe: storageKey(RAW_AUDIO_KEY),
  },
  voiceCleanup: {
    standard: false,
    read: () => readCleanupGrant() !== null,
    apply: (value) => {
      if (typeof value === "boolean") chooseTranscriptCleanup(value);
    },
    subscribe: storageKey(CLEANUP_KEY),
  },
  // One choice over two settings: "tray" is the client's `keepRunningInTray`, and the desktop app
  // keeps what closing does without it.
  closeWindowBehavior: {
    standard: "ask",
    read: () => {
      const bridge = window.desktopBridge;
      if (bridge?.setCloseWindowBehavior === undefined) return undefined;
      return getClientSettings().keepRunningInTray
        ? "tray"
        : (bridge.getCloseWindowBehavior?.() ?? "ask");
    },
    apply: (value) => {
      const bridge = window.desktopBridge;
      const keepRunningInTray = value === "tray";
      if (keepRunningInTray ? bridge?.supportsTray !== true : !isCloseWindowBehavior(value)) return;
      if (getClientSettings().keepRunningInTray !== keepRunningInTray) {
        void persistClientSettingsPatch({ keepRunningInTray });
      }
      // Without an icon to go to, the app asks; an earlier "Quit everything" must not decide then.
      const behavior = isCloseWindowBehavior(value) ? value : "ask";
      void bridge?.setCloseWindowBehavior?.(behavior).catch((error: unknown) => {
        console.error("Could not change what closing the window does.", error);
      });
    },
    subscribe: (listener) => {
      const stops = [subscribeClientSettings(listener), subscribeSavedByApp(listener)];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
  },
} satisfies Record<string, LocalSetting>;

export type LocalKey = keyof typeof LOCAL_SETTINGS;
export const isLocalKey = (key: string): key is LocalKey => Object.hasOwn(LOCAL_SETTINGS, key);
export const localSetting = (key: LocalKey): LocalSetting => LOCAL_SETTINGS[key];
export const LOCAL_KEYS = Object.keys(LOCAL_SETTINGS).filter(isLocalKey);
