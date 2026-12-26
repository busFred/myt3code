import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { toastManager } from "../ui/toast";

/** Opens a browser tab for a thread, and says so when the browser settings cannot be read. */
export function useAddBrowserTab(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  return async (
    from: { readonly profileId?: string; readonly duplicateFrom?: PreviewSessionSnapshot } = {},
  ) => {
    const result = await addBrowserSurface({ threadRef, openPreview, ...from });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isBrowserSettingsReadError(error)) {
      toastManager.add({
        type: "error",
        title: gt`Unable to open browser`,
        description: errorDisplayMessage(error, m) ?? error.message,
      });
    }
  };
}
