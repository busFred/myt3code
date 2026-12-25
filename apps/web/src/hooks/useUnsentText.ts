import { useEffect } from "react";

import { addUnsentText } from "~/workSavers";
import { useStableCallback } from "./useStableCallback";

/** Tells the app of typed text that ends with this component, also while its field is not shown. */
export function useUnsentText(holds: () => boolean): void {
  const stable = useStableCallback(holds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers with the app, which asks before it restarts
  useEffect(() => addUnsentText(stable), [stable]);
}
