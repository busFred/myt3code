import type { ClientSettings, NotificationSound } from "@t3tools/contracts/settings";

/** "input" is a session that needs the user, "completion" one that finished. */
export type NotificationKind = "completion" | "input";

export interface NotificationChoice {
  readonly alert: boolean;
  readonly sound: NotificationSound;
  /** 0 to 100. */
  readonly volume: number;
}

type NotificationSettings = Pick<
  ClientSettings,
  | "notificationMode"
  | "notifyNeedsYouAlert"
  | "notifyNeedsYouSound"
  | "notifyNeedsYouVolume"
  | "notifyFinishedAlert"
  | "notifyFinishedSound"
  | "notifyFinishedVolume"
>;

/**
 * What each kind of notification does. Null is a choice the user never made, which follows
 * `notificationMode`, the one setting older versions had: only someone who asked for notifications
 * without sound gets no bell when a session needs them.
 */
export function notificationChoices(
  settings: NotificationSettings,
): Record<NotificationKind, NotificationChoice> {
  const mode = settings.notificationMode;
  const alerts = mode === "notifications" || mode === "notifications-and-sound";
  const sounds = mode === "sound" || mode === "notifications-and-sound";
  return {
    input: {
      alert: settings.notifyNeedsYouAlert ?? alerts,
      sound: settings.notifyNeedsYouSound ?? (mode === "notifications" ? "none" : "bus-bell"),
      volume: settings.notifyNeedsYouVolume,
    },
    completion: {
      alert: settings.notifyFinishedAlert ?? alerts,
      sound: settings.notifyFinishedSound ?? (sounds ? "t3-done" : "none"),
      volume: settings.notifyFinishedVolume,
    },
  };
}
