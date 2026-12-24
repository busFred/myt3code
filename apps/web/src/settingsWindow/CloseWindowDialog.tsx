import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";

import { saveUnsavedEdits } from "./unsavedEdits";

/** Asks what to do with unsaved edits when the window closes or the desktop app quits. */
export function CloseWindowDialog() {
  const gt = useGT();
  const [state, setState] = useState<"closed" | "asking" | "saving" | "failed">("closed");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop app asks over IPC before it closes this window
  useEffect(() => window.desktopBridge?.onSettingsWindowClose?.(() => setState("asking")), []);
  const answer = (proceed: boolean) => {
    setState("closed");
    void window.desktopBridge?.answerSettingsWindowClose?.(proceed);
  };
  const save = async () => {
    setState("saving");
    if (await saveUnsavedEdits()) answer(true);
    else setState("failed");
  };
  return (
    <AlertDialog
      open={state !== "closed"}
      onOpenChange={(open) => {
        if (!open && state !== "saving") answer(false);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Save your changes?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {state === "failed"
              ? gt`Some files could not be saved. Cancel to see why.`
              : gt`Your edits to skills or instructions are lost if you don't save them.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={state === "saving"} onClick={() => answer(false)}>
            <T>Cancel</T>
          </Button>
          <Button
            variant="destructive-outline"
            disabled={state === "saving"}
            onClick={() => answer(true)}
          >
            <T>Don't save</T>
          </Button>
          <Button disabled={state === "saving"} onClick={() => void save()}>
            <T>Save</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
