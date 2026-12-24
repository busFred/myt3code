import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { useSettingsSearch } from "../searchContext";

/**
 * One item of a list, such as a machine or an account: 35 px, and the whole row opens it.
 * Give it a status `dot` or an `icon`, not both; a dot only ever means status.
 */
export function ListRow({
  name,
  dot,
  icon,
  detail,
  onOpen,
}: {
  readonly name: ReactNode;
  /** `label` says the status in words, such as "Online". */
  readonly dot?: { readonly on: boolean; readonly label: string };
  readonly icon?: ReactNode;
  /** Muted text at the right. */
  readonly detail?: ReactNode;
  readonly onOpen: () => void;
}) {
  if (useSettingsSearch()) return null;
  return (
    <button
      type="button"
      data-slot="setting-list-row"
      className="flex h-8.75 w-full cursor-pointer items-center border-b border-border px-1.5 text-start text-sm outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11"
      onClick={onOpen}
    >
      {dot ? (
        <SharedTooltipTrigger
          label={dot.label}
          render={
            <span
              role="img"
              aria-label={dot.label}
              className={cn(
                "me-2 size-2.5 shrink-0 rounded-full",
                dot.on ? "bg-success" : "bg-foreground/28",
              )}
            />
          }
        />
      ) : null}
      {icon ? (
        <span className="me-2.25 flex size-5 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      {detail ? (
        <span className="ms-3 max-w-1/2 truncate text-xs text-muted-foreground">{detail}</span>
      ) : null}
      <ChevronRightIcon
        aria-hidden
        className="ms-2 size-3.5 shrink-0 text-muted-foreground rtl:rotate-180"
      />
    </button>
  );
}
