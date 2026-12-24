import { useEffect, useState } from "react";

const READ_WAIT_MS = 5_000;

/** True once a screen that acts on what machines report has waited long enough for their answers. */
export function useReadWait(): boolean {
  const [waited, setWaited] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a machine that never answers must not block the button for good
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), READ_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return waited;
}
