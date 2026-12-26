import { T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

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

/** Asks first: hiding a question keeps it, and this takes it from the agent. */
export function DismissQuestionButton({
  nested = false,
  disabled,
  onDismiss,
}: {
  /** Inside the card's own button, which hides it. */
  readonly nested?: boolean;
  readonly disabled: boolean;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        {...(nested
          ? { render: <span role="button" tabIndex={0} />, nativeButton: false }
          : { type: "button" })}
        size="xs"
        variant="destructive"
        disabled={disabled}
        data-pending-user-input-dismiss
        aria-label={gt`Dismiss question`}
        title={gt`Dismiss question`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setAsking(true);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          setAsking(true);
        }}
      >
        <Trash2Icon aria-hidden className="hidden @max-[24rem]/composer-surface:block" />
        <span className="@max-[24rem]/composer-surface:hidden">
          <T context="verb, dismiss a question">Dismiss</T>
        </span>
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        {/* React hands a portal's events on to the card, which would hide or answer the question. */}
        <AlertDialogPopup
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Dismiss this question?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>The agent gets no answer.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T context="verb, keep the question open">Keep</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setAsking(false);
                onDismiss();
              }}
            >
              <T context="verb, dismiss a question">Dismiss</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
