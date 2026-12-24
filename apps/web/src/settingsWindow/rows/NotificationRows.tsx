import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { NotificationSound } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { notificationChoices, type NotificationKind } from "~/notificationSettings";
import { OWN_SOUND_STORAGE_KEY, OwnSound } from "~/ownNotificationSound";
import { chooseOwnSound, tryNotificationSound } from "~/threadNotifications";

import { ButtonControl, SelectControl, SliderControl, SwitchControl } from "../ui/controls";
import { Row } from "../ui/Row";
import type { RowExtras } from "./rowExtras";

type KindRow = RowExtras & {
  /** "input" when a session needs the user, "completion" when one finishes. */
  readonly kind: NotificationKind;
};

const ROW_IDS = {
  input: {
    alert: "notify-needs-you",
    sound: "notify-needs-you-sound",
    volume: "notify-needs-you-volume",
  },
  completion: {
    alert: "notify-finished",
    sound: "notify-finished-sound",
    volume: "notify-finished-volume",
  },
} as const;

const useChoice = (kind: NotificationKind) =>
  notificationChoices(useClientSettings((settings) => settings))[kind];

export function NotificationAlertRow({ kind, ...extras }: KindRow) {
  const gt = useGT();
  const { alert } = useChoice(kind);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const change = async (next: boolean) => {
    setProblem(null);
    if (next) {
      if (typeof Notification === "undefined" || !window.isSecureContext) {
        setProblem(gt`Alerts need the desktop app, or a browser over HTTPS.`);
        return;
      }
      setAsking(true);
      const permission = await settlePromise(() => Notification.requestPermission());
      setAsking(false);
      if (permission._tag === "Failure" || permission.value !== "granted") {
        setProblem(gt`Allow alerts in your browser or system settings, then turn this on again.`);
        return;
      }
    }
    void updateClientSettings(
      kind === "input" ? { notifyNeedsYouAlert: next } : { notifyFinishedAlert: next },
    );
  };
  return (
    <Row
      id={ROW_IDS[kind].alert}
      {...extras}
      {...(problem === null ? {} : { help: problem })}
      control={
        <SwitchControl checked={alert} disabled={asking} onChange={(next) => void change(next)} />
      }
    />
  );
}

/** A hidden file input. `pick` opens it; `onKept` runs once the file is stored. */
function useOwnSoundPicker(onKept?: () => void) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  const keep = async (file: File) => {
    const kept = await settlePromise(() => chooseOwnSound(file));
    if (kept._tag === "Success" && kept.value) {
      onKept?.();
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not use ${{ name: file.name }}`,
      description:
        kept._tag === "Failure"
          ? gt`This browser could not store the file.`
          : gt`Choose an MP3, WAV or OGG file of at most 10 MB.`,
    });
  };
  return {
    pick: () => inputRef.current?.click(),
    input: (
      <input
        ref={inputRef}
        type="file"
        hidden
        accept="audio/mpeg,audio/wav,audio/ogg,.mp3,.wav,.ogg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          // The same file can be chosen again after a failure.
          event.currentTarget.value = "";
          if (file) void keep(file);
        }}
      />
    ),
  };
}

export function NotificationSoundRow({ kind, ...extras }: KindRow) {
  const gt = useGT();
  const { sound } = useChoice(kind);
  const [own] = useLocalStorage(OWN_SOUND_STORAGE_KEY, null, OwnSound);
  const save = (next: NotificationSound) =>
    void updateClientSettings(
      kind === "input" ? { notifyNeedsYouSound: next } : { notifyFinishedSound: next },
    );
  const picker = useOwnSoundPicker(() => save("own"));
  const play = async () => {
    const played = await settlePromise(() => tryNotificationSound(kind));
    if (played._tag === "Failure")
      toastManager.add({ type: "error", title: gt`Could not play the sound` });
  };
  return (
    <Row
      id={ROW_IDS[kind].sound}
      {...extras}
      control={
        <>
          <SelectControl
            value={sound}
            options={[
              { value: "bus-bell", label: gt`Bus bell` },
              { value: "meow", label: gt`Meow` },
              { value: "t3-attention", label: gt`T3 attention` },
              { value: "t3-done", label: gt`T3 done` },
              { value: "own", label: gt`My own file` },
              { value: "none", label: gt`None` },
            ]}
            onChange={(next) => (next === "own" && own === null ? picker.pick() : save(next))}
          />
          {picker.input}
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Play the sound`}
            disabled={sound === "none"}
            onClick={() => void play()}
          >
            <PlayIcon />
          </Button>
        </>
      }
    />
  );
}

export function NotificationVolumeRow({ kind, ...extras }: KindRow) {
  const { sound, volume } = useChoice(kind);
  return (
    <Row
      id={ROW_IDS[kind].volume}
      {...extras}
      control={
        <SliderControl
          value={volume}
          disabled={sound === "none"}
          onCommit={(next) =>
            void updateClientSettings(
              kind === "input" ? { notifyNeedsYouVolume: next } : { notifyFinishedVolume: next },
            )
          }
        />
      }
    />
  );
}

export function OwnSoundRow(extras: RowExtras) {
  const [own] = useLocalStorage(OWN_SOUND_STORAGE_KEY, null, OwnSound);
  const picker = useOwnSoundPicker();
  return (
    <Row
      id="notify-own-sound"
      {...extras}
      control={
        <>
          {own ? (
            <span className="min-w-0 truncate text-sm text-muted-foreground">{own.name}</span>
          ) : null}
          {picker.input}
          <ButtonControl onClick={picker.pick}>
            <T>Choose</T>
          </ButtonControl>
        </>
      }
    />
  );
}

export function EvenLoudnessRow(extras: RowExtras) {
  const even = useClientSettings((settings) => settings.notifySoundsEvenLoudness);
  return (
    <Row
      id="notify-even-loudness"
      {...extras}
      control={
        <SwitchControl
          checked={even}
          onChange={(next) => void updateClientSettings({ notifySoundsEvenLoudness: next })}
        />
      }
    />
  );
}
