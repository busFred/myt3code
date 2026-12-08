import { TriangleAlertIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  readSecretCopyDialogState,
  respondToSecretCopyDialog,
  subscribeSecretCopyDialogHost,
} from "./secretCopyDialog";

/** The question every action that sends a saved key to other machines asks first. */
export function SecretCopyDialogHost() {
  const gt = useGT();
  const { open, request } = useSyncExternalStore(
    subscribeSecretCopyDialogHost,
    readSecretCopyDialogState,
    readSecretCopyDialogState,
  );
  const items = request?.items.join(", ") ?? "";
  const replace = request?.replace === true;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) respondToSecretCopyDialog(false);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <div className="flex items-center gap-2.5">
            <TriangleAlertIcon aria-hidden className="size-6 shrink-0 text-destructive" />
            <AlertDialogTitle>
              {replace
                ? gt`Replace the key on other machines?`
                : gt`Copy the saved key to other machines?`}
            </AlertDialogTitle>
          </div>
          <AlertDialogDescription render={<div />} className="grid gap-3">
            <p>
              {replace
                ? gt`These machines already have their own key for ${{ items }}. This overwrites it with the key saved on this machine:`
                : gt`This sends the saved key for ${{ items }} from this machine to:`}
            </p>
            <ul className="list-disc ps-5 font-medium text-foreground">
              {request?.targets.map((target) => (
                <li key={target.id}>{target.label}</li>
              ))}
            </ul>
            <p className="font-medium text-destructive-foreground">
              <T>
                Anyone with full access to those machines can use the key. It travels directly from
                this machine to each of them, never through T3 Connect.
              </T>
            </p>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={() => respondToSecretCopyDialog(true)}>
            {replace ? gt`Replace key` : gt`Copy key`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
