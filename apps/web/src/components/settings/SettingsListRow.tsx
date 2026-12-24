import { Tabs } from "@base-ui/react/tabs";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSettingsEditor } from "./SettingsEditorContext";

type DetailTab = { id: string; label: string; content: ReactNode };

type Details = {
  readonly tab: string | null;
  readonly onTabChange: (tab: string | null) => void;
  readonly tabs: readonly [DetailTab, ...DetailTab[]];
};

export function SettingsListRow({
  icon,
  label,
  subtitle,
  tooltip,
  tone,
  dimmed,
  details,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly subtitle: ReactNode;
  readonly tooltip?: ReactNode;
  readonly tone?: "error" | "warning" | "muted";
  readonly dimmed?: boolean;
  readonly details?: Details;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const editor = useSettingsEditor();
  const active = details?.tab ?? null;
  const detailsLabel = gt`Details for ${{ host: label }}`;
  return (
    <div
      className={cn(
        "group/env-row px-3 py-2 sm:px-4",
        editor && "border-t border-border/50 not-last:mb-0",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div
          className={cn("flex min-w-0 flex-1 basis-36 items-center gap-2", dimmed && "opacity-60")}
        >
          <div className="shrink-0 text-muted-foreground">{icon}</div>
          <SharedTooltipTrigger
            render={<div className="min-w-0" />}
            label={
              <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                <strong>{label}</strong>
                <div>{tooltip ?? subtitle}</div>
              </div>
            }
          >
            <h3
              dir="auto"
              className={cn(
                "truncate text-start font-semibold leading-4.5",
                editor ? "text-(length:--settings-row-text-size)" : "text-sm",
              )}
            >
              {label}
            </h3>
            <div
              className={cn(
                "flex items-center gap-1 text-xs text-muted-foreground",
                tone === "error" && "text-destructive",
                tone === "warning" && "text-warning-foreground",
              )}
            >
              {tone === "error" || tone === "warning" ? (
                <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
              ) : null}
              <div className="min-w-0 truncate">{subtitle}</div>
            </div>
          </SharedTooltipTrigger>
        </div>
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1 pointer-coarse:gap-3">
          {details ? (
            <Button
              variant="ghost"
              size="xs"
              aria-label={detailsLabel}
              aria-expanded={active !== null}
              aria-controls={active === null ? undefined : id}
              onClick={() => details.onTabChange(active === null ? details.tabs[0].id : null)}
            >
              <T>Details</T>
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3.5", active !== null && "rotate-180")}
              />
            </Button>
          ) : null}
          {children}
        </div>
      </div>
      {details && active !== null ? (
        <Tabs.Root
          id={id}
          value={active}
          onValueChange={(value) => {
            if (typeof value === "string") details.onTabChange(value);
          }}
          className="mt-2 rounded-md border border-border/60 bg-muted/25 px-2.5 text-xs [overflow-wrap:anywhere] sm:ms-6"
        >
          <Tabs.List
            aria-label={detailsLabel}
            className="flex flex-wrap gap-x-2 border-b border-border/50"
          >
            {details.tabs.map((tab) => (
              <Tabs.Tab
                key={tab.id}
                value={tab.id}
                className="cursor-pointer border-b-2 border-transparent px-1 py-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:border-primary data-active:text-foreground forced-colors:data-active:outline-2 forced-colors:data-active:outline-solid forced-colors:data-active:-outline-offset-2"
              >
                {tab.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {details.tabs.map((tab) => (
            <Tabs.Panel key={tab.id} value={tab.id} className="min-w-0 focus-visible:outline-ring">
              {tab.content}
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      ) : null}
    </div>
  );
}

export function SettingsDetailLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4">
      <dt>{label}</dt>
      <dd className="min-w-0 text-muted-foreground">{children}</dd>
    </div>
  );
}
