import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "~/lib/utils";

import {
  primaryServerProvidersAtom,
  primaryServerProvidersIgnoringCheckedAtAtom,
} from "../../state/server";
import {
  getProviderUpdateRows,
  type ProviderUpdateRow,
} from "../ProviderUpdateLaunchNotification.logic";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuItem } from "../ui/sidebar";
import { DesktopUpdateStatusIcon } from "./DesktopUpdateStatusIcon";

const DONE_VISIBLE_MS = 3_000;

const isActive = ({ status }: ProviderUpdateRow) => status === "running" || status === "waiting";
const needsUser = ({ status }: ProviderUpdateRow) => status === "failed" || status === "unchanged";

/** This machine's agent updates: the ones going on, and results the user has not seen or dismissed. */
export function useProviderUpdates() {
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleAfterIso, setVisibleAfterIso] = useState<string | undefined>();
  // Read live check times once to leave out results from before, then ignore check-time-only pushes.
  const providers = useAtomValue(
    visibleAfterIso === undefined
      ? primaryServerProvidersAtom
      : primaryServerProvidersIgnoringCheckedAtAtom,
  );
  const latestCheck = providers
    .map(({ checkedAt }) => checkedAt)
    .toSorted()
    .at(-1);
  if (visibleAfterIso === undefined && latestCheck !== undefined) setVisibleAfterIso(latestCheck);
  const cutoff = visibleAfterIso ?? latestCheck;
  const rows = getProviderUpdateRows(providers, {
    ...(cutoff === undefined ? {} : { visibleAfterIso: cutoff }),
    dismissedKeys,
  });
  return {
    rows,
    updating: rows.some(isActive),
    dismiss: (dismissed: ReadonlyArray<ProviderUpdateRow>) =>
      setDismissedKeys(
        (previous) =>
          new Set([...previous, ...dismissed.flatMap(({ dismissKey }) => dismissKey ?? [])]),
      ),
  };
}

function RowDot({ status }: Pick<ProviderUpdateRow, "status">) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        status === "running"
          ? "border-2 border-primary"
          : status === "done"
            ? "bg-success"
            : status === "waiting"
              ? "bg-muted-foreground/40"
              : status === "failed"
                ? "bg-destructive"
                : "bg-warning",
      )}
    />
  );
}

function UpdateRow({ row }: { readonly row: ProviderUpdateRow }) {
  const gt = useGT();
  const state = {
    running:
      row.fromVersion && row.toVersion ? `${row.fromVersion} → ${row.toVersion}` : gt`Updating`,
    waiting: gt`Waiting`,
    done: gt`Done`,
    failed: gt`Failed`,
    unchanged: gt`Still out of date`,
  }[row.status];
  return (
    <li>
      <div className="flex items-center gap-2 text-sm">
        <RowDot status={row.status} />
        <span className="min-w-0 flex-1 truncate">{row.name}</span>
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            row.status === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {state}
        </span>
      </div>
      {row.detail ? (
        <p className="ps-4 text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.detail}</p>
      ) : null}
    </li>
  );
}

/** Stands in for the update button while agents update; a failure keeps it until it is dismissed. */
export function SidebarProviderUpdateButton({
  rows,
  updating,
  dismiss,
}: ReturnType<typeof useProviderUpdates>) {
  const gt = useGT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const problems = rows.filter(needsUser);
  const doneKeys = rows
    .filter(({ status }) => status === "done")
    .map(({ dismissKey }) => dismissKey);
  const donePassed = !updating && !open && doneKeys.length > 0 ? doneKeys.join("|") : null;
  const dismissDone = useEffectEvent(() => dismiss(rows.filter(({ status }) => status === "done")));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that takes finished updates off the button after the user could see them
  useEffect(() => {
    if (donePassed === null) return;
    const timer = window.setTimeout(dismissDone, DONE_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [donePassed]);

  if (rows.length === 0) return null;
  const names = (some: ReadonlyArray<ProviderUpdateRow>) => some.map(({ name }) => name).join(", ");
  const failedNames = names(problems);
  const label = updating
    ? gt`Updating ${{ agents: names(rows.filter(isActive)) }}`
    : problems.length > 0
      ? gt`Not updated: ${{ agents: failedNames }}`
      : gt`Updated ${{ agents: names(rows) }}`;
  // An update tells no percentage, so one going on counts as half.
  const progress = rows.reduce(
    (sum, row) => sum + (row.status === "running" ? 0.5 : isActive(row) ? 0 : 1),
    0,
  );
  return (
    <SidebarMenuItem
      data-sidebar-update=""
      className="ms-auto shrink-0 [[data-sidebar-update]+&]:ms-0"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          openOnHover
          delay={150}
          closeDelay={150}
          render={
            <button
              type="button"
              aria-label={label}
              className={cn(
                "relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-sidebar-control-surface outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset",
                updating && "text-primary",
              )}
            />
          }
        >
          {updating ? (
            <DesktopUpdateStatusIcon
              status="downloading"
              downloadPercent={(progress / rows.length) * 100}
            />
          ) : problems.length > 0 ? (
            <TriangleAlertIcon className="size-4 text-destructive" />
          ) : (
            <CircleCheckIcon className="size-4 text-success" />
          )}
          {updating && problems.length > 0 ? (
            <span
              aria-hidden
              className="absolute top-0 right-0 size-2 rounded-full bg-destructive ring-2 ring-sidebar"
            />
          ) : null}
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" width="md" padding="compact" aria-label={label}>
          <ul className="flex flex-col gap-2 py-1">
            {rows.map((row) => (
              <UpdateRow key={row.key} row={row} />
            ))}
          </ul>
          {problems.length > 0 ? (
            <div className="mt-2 flex justify-end gap-1">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Open settings</T>
              </Button>
              <Button size="xs" variant="ghost" onClick={() => dismiss(problems)}>
                <T>Dismiss</T>
              </Button>
            </div>
          ) : null}
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}
