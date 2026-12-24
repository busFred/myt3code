import { useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import {
  type BrowserMicrophone,
  listAudioInputs,
  updateMicrophoneOrder,
} from "~/speech/browserMicrophones";
import { rememberMicrophones } from "~/speech/microphoneOrder";

/** The microphones connected now, kept current while a setting shows them. */
export function useMicrophones() {
  const [microphones, setMicrophones] = useState<readonly BrowserMicrophone[]>([]);
  const refresh = useStableCallback(async () => {
    const devices = await listAudioInputs().catch(() => []);
    setMicrophones(devices);
    if (devices.length > 0) updateMicrophoneOrder((order) => rememberMicrophones(order, devices));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists the microphones, which only the browser knows, and follows plugging and unplugging
  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.enumerateDevices) return;
    const onChange = () => void refresh();
    queueMicrotask(onChange);
    mediaDevices.addEventListener("devicechange", onChange);
    return () => mediaDevices.removeEventListener("devicechange", onChange);
  }, [refresh]);
  return { microphones, refresh };
}
