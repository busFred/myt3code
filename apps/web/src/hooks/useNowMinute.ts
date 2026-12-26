import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const never = () => () => {};

/** Without `running`, the time as of the last render. */
export function useNowMinute(running = true): string {
  return useSyncExternalStore(
    running ? minuteTick.subscribe : never,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
}
