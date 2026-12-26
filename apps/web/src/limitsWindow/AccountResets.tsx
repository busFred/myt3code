import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import { TicketIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ResetCreditDialog, useResetCredit } from "~/components/usage/UsageLimits";

/** The saved resets of an account, beside its name. Nothing for an account without any. */
export function AccountResets({
  account,
  redeemAt,
  now,
}: {
  readonly account: LimitAccount;
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const {
    canManageProviders,
    choice,
    confirming,
    setConfirming,
    confirm,
    busyKey,
    status,
    redeem,
  } = useResetCredit(redeemAt.environmentId);
  const credits = account.limits.resetCredits;
  const count = credits?.availableCount ?? 0;
  if (count === 0 && status === null) return null;
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="micro"
              variant="ghost"
              aria-label={gt`${plural(
                { count },
                {
                  one: part`${{ count }} reset credit banked`,
                  other: part`${{ count }} reset credits banked`,
                },
              )}`}
            />
          }
        >
          <TicketIcon className="size-3" />
          {count}
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="start" padding="compact">
          <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {credits
              ? resetCreditChoices(credits, redeemAt.input, now, true, m).map((option) => (
                  <span key={option.key} className="flex items-center gap-3">
                    <span className="tabular-nums">{option.summary}</span>
                    {option.availableCount > 0 ? (
                      <Button
                        size="xs"
                        variant="outline"
                        className="ms-auto"
                        disabled={busyKey !== null || !canManageProviders}
                        onClick={() => {
                          setOpen(false);
                          confirm(option);
                        }}
                      >
                        {busyKey === option.key ? gt`Using…` : option.actionLabel}
                      </Button>
                    ) : null}
                  </span>
                ))
              : null}
            <span role="status" className="text-foreground empty:hidden">
              {status}
            </span>
          </div>
        </PopoverPopup>
      </Popover>
      {/* Beside the popover, not in it: it closes as the question opens. */}
      <ResetCreditDialog
        open={confirming}
        onOpenChange={setConfirming}
        choice={choice}
        onConfirm={() => void redeem().then(() => setOpen(true))}
        disabled={!canManageProviders}
      />
    </>
  );
}
