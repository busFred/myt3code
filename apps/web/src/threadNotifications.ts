import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ClientSettings, NotificationSound } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

import busBellUrl from "./assets/notification-bus-bell.mp3";
import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";
import meowUrl from "./assets/notification-meow.mp3";
import { getClientSettings } from "./hooks/useSettings";
import { audibleRange, evenLoudnessGain } from "./lib/soundLevels";
import { notificationChoices, type NotificationKind } from "./notificationSettings";
import { readOwnSound, readOwnSoundFile, saveOwnSound } from "./ownNotificationSound";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg({ context: "notification setting, no notifications or sound" })`Off`,
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string | Msg>;

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

const SOUND_URLS = {
  "bus-bell": busBellUrl,
  meow: meowUrl,
  "t3-attention": inputUrl,
  "t3-done": completionUrl,
} satisfies Partial<Record<NotificationSound, string>>;

const DEFAULT_SOUNDS = {
  input: "bus-bell",
  completion: "t3-done",
} as const satisfies Record<NotificationKind, NotificationSound>;

const OWN_SOUND_MAX_SECONDS = 10;
const FADE_SECONDS = 0.03;
const OWN_SOUND_MAX_BYTES = 10 * 1024 * 1024;

interface LoadedSound {
  readonly buffer: AudioBuffer;
  /** Seconds. */
  readonly start: number;
  readonly duration: number;
  readonly evenGain: number;
}

let audioContext: AudioContext | undefined;
const sounds = new Map<string, Promise<LoadedSound>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<string, number>();

function measureSound(buffer: AudioBuffer, own: boolean): LoadedSound {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index),
  );
  const heard = own ? audibleRange(channels, buffer.sampleRate) : { start: 0, end: buffer.length };
  const end = own
    ? Math.min(heard.end, heard.start + OWN_SOUND_MAX_SECONDS * buffer.sampleRate)
    : heard.end;
  return {
    buffer,
    start: heard.start / buffer.sampleRate,
    duration: (end - heard.start) / buffer.sampleRate,
    evenGain: evenLoudnessGain(channels, buffer.sampleRate, { start: heard.start, end }),
  };
}

/** Its key among the loaded sounds, and how to load it. An own file that is not here is the default. */
function soundSource(sound: Exclude<NotificationSound, "none">, kind: NotificationKind) {
  const own = sound === "own" ? readOwnSound() : null;
  if (own) {
    return {
      key: own.id,
      own: true,
      read: async () => {
        const data = await readOwnSoundFile(own.id);
        if (!data) throw new Error("The sound file is gone.");
        return data;
      },
    };
  }
  const url = SOUND_URLS[sound === "own" ? DEFAULT_SOUNDS[kind] : sound];
  return {
    key: url,
    own: false,
    read: () => fetch(url).then((response) => response.arrayBuffer()),
  };
}

function loadSound(
  context: AudioContext,
  source: ReturnType<typeof soundSource>,
): Promise<LoadedSound> {
  let sound = sounds.get(source.key);
  if (!sound) {
    sound = source
      .read()
      .then((data) => context.decodeAudioData(data))
      .then((buffer) => measureSound(buffer, source.own))
      .catch((error: unknown) => {
        sounds.delete(source.key);
        throw error;
      });
    sounds.set(source.key, sound);
  }
  return sound;
}

function startSound(context: AudioContext, sound: LoadedSound, volume: number) {
  const source = context.createBufferSource();
  const gain = context.createGain();
  const level =
    (volume / 100) * (getClientSettings().notifySoundsEvenLoudness ? sound.evenGain : 1);
  const end = context.currentTime + sound.duration;
  gain.gain.value = level;
  // A file cut off in the middle would end with a click.
  gain.gain.setValueAtTime(level, Math.max(context.currentTime, end - FADE_SECONDS));
  gain.gain.linearRampToValueAtTime(0, end);
  source.buffer = sound.buffer;
  source.connect(gain);
  gain.connect(context.destination);
  source.start(0, sound.start, sound.duration);
  return source;
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio() {
  // Firefox's dom.webaudio.enabled=false removes AudioContext.
  if (typeof AudioContext === "undefined") return;
  const firstUnlock = audioContext === undefined;
  audioContext ??= new AudioContext();
  void audioContext.resume().catch(() => undefined);
  if (!firstUnlock) return;
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  const choices = notificationChoices(getClientSettings());
  for (const kind of ["completion", "input"] as const) {
    const { sound } = choices[kind];
    if (sound === "none") continue;
    void loadSound(audioContext, soundSource(sound, kind)).catch(() => undefined);
  }
}

/** Plays the user's sound for this kind, if they want one. */
export async function playNotificationSound(kind: NotificationKind) {
  const { sound } = notificationChoices(getClientSettings())[kind];
  if (sound === "none" || !audioContext || audioContext.state !== "running") return;
  const context = audioContext;
  const source = soundSource(sound, kind);
  try {
    const loaded = await loadSound(context, source);
    const now = notificationChoices(getClientSettings())[kind];
    if (now.sound !== sound || context.state !== "running") return;
    // Coalesce same-sound bursts after decode to avoid clipping; different sounds keep separate slots.
    if (context.currentTime < (playingUntil.get(source.key) ?? 0)) return;
    startSound(context, loaded, now.volume);
    playingUntil.set(source.key, context.currentTime + loaded.duration);
  } catch {
    // A failed load is retried on the next alert.
  }
}

let trial: AudioBufferSourceNode | undefined;

/** Plays the sound of this kind now, for the play button in settings. Rejects when it cannot. */
export async function tryNotificationSound(kind: NotificationKind) {
  unlockNotificationAudio();
  const { sound, volume } = notificationChoices(getClientSettings())[kind];
  if (sound === "none" || !audioContext) return;
  await audioContext.resume();
  const loaded = await loadSound(audioContext, soundSource(sound, kind));
  trial?.stop();
  trial = startSound(audioContext, loaded, volume);
}

/** Keeps a file as the user's own sound. False when it is not a sound this browser can play. */
export async function chooseOwnSound(file: File): Promise<boolean> {
  unlockNotificationAudio();
  if (!audioContext || file.size > OWN_SOUND_MAX_BYTES) return false;
  const data = await file.arrayBuffer();
  // Decoding takes the buffer it is given.
  const decoded = await audioContext.decodeAudioData(data.slice(0)).catch(() => null);
  if (!decoded) return false;
  await saveOwnSound(file.name, data);
  return true;
}
