import { useMessages } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useSettingsWindowLocation } from "../location";
import { settingsPageDefinition } from "../registry";
import { PageHeading } from "./Page";

/** A screen opened from a page or another screen, in the same window, with a way back. */
export function SubScreen({
  title,
  help,
  parentTitle,
  action,
  footer,
  children,
}: {
  readonly title: ReactNode;
  readonly help?: ReactNode;
  /** Names the screen this one opened from; the page's own name when left out. */
  readonly parentTitle?: ReactNode;
  readonly action?: ReactNode;
  /** Buttons below the rows, main one first. */
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}) {
  const m = useMessages();
  const { page, back } = useSettingsWindowLocation();
  return (
    <>
      <button
        type="button"
        className="mb-1.5 flex max-w-full cursor-pointer items-center gap-0.5 rounded-sm text-sm text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
        onClick={back}
      >
        <ChevronLeftIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
        <span className="truncate">{parentTitle ?? m(settingsPageDefinition(page).name)}</span>
      </button>
      <PageHeading title={title} action={action} />
      {help ? <p className="mt-0.5 text-sm text-muted-foreground">{help}</p> : null}
      {children}
      {footer ? <div className="mt-3 flex flex-wrap gap-2">{footer}</div> : null}
    </>
  );
}
