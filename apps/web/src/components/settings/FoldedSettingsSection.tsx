import { SettingsGroup } from "./SettingsGroup";
import { useLocale } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useContext, useState } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SettingsEditorCategory } from "./SettingsEditorContext";
import { useSettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";

export function FoldedSettingsSection({
  id,
  title,
  summary,
  control,
  headerPlacement = "inside",
  collapsedContent,
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly summary?: string | null;
  readonly control?: ReactNode;
  readonly headerPlacement?: "inside" | "outside";
  /** Shown under the header only while folded. */
  readonly collapsedContent?: ReactNode;
  readonly children: ReactNode;
}) {
  const editor = useContext(SettingsEditorCategory) !== null;
  const locale = useLocale();
  const treeLabel = editor ? (typeof title === "string" ? title : locale) : undefined;
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const targetRef = useSettingsSearchTarget<HTMLElement>(id);
  // A search jump lands inside the fold, so open it before the scroll runs.
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    if (searchTargetId === id && !open) setOpen(true);
  }

  if (headerPlacement === "outside") {
    return (
      <section
        data-settings-tree-section={editor ? "" : undefined}
        id={id}
        ref={targetRef}
        tabIndex={-1}
        className="outline-none"
      >
        <Collapsible open={open} onOpenChange={setOpen}>
          <div className={editor ? "space-y-1" : "space-y-2.5"}>
            <div
              data-settings-scroll-target
              className="flex min-h-7 items-start justify-between gap-4 px-3 sm:px-4"
            >
              <h2>
                <CollapsibleTrigger
                  className={cn(
                    "flex min-h-7 items-center gap-2 rounded-md text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    editor ? "font-semibold text-foreground" : "font-normal text-foreground/70",
                  )}
                >
                  <span data-settings-tree-label={treeLabel}>{title}</span>
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                </CollapsibleTrigger>
              </h2>
              {control}
            </div>
            <CollapsiblePanel>
              <SettingsGroup>{children}</SettingsGroup>
            </CollapsiblePanel>
          </div>
        </Collapsible>
      </section>
    );
  }

  return (
    <section
      data-settings-tree-section={editor ? "" : undefined}
      id={id}
      ref={targetRef}
      tabIndex={-1}
      className="outline-none"
    >
      <Collapsible open={open} onOpenChange={setOpen} render={<SettingsGroup divided={false} />}>
        {/* Controls drop below the title once it and 2.5rem of summary no longer fit beside them. */}
        <div className="flex flex-wrap items-center gap-x-4 px-3 sm:px-4">
          <CollapsibleTrigger
            className={cn(
              "flex min-w-0 flex-1 basis-auto items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-md",
              editor ? "min-h-7" : "min-h-11 py-2",
            )}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className={cn("shrink-0 text-sm", editor ? "font-semibold" : "font-medium")}>
              <span data-settings-tree-label={treeLabel}>{title}</span>
            </span>
            {summary ? (
              <span className="min-w-10 grow truncate text-xs text-muted-foreground contain-inline-size">
                {summary}
              </span>
            ) : null}
          </CollapsibleTrigger>
          {control ? (
            <div className="ms-auto flex max-w-full items-center py-1.5">{control}</div>
          ) : null}
        </div>
        {!open && collapsedContent ? (
          <div className={editor ? "empty:hidden" : "border-t border-border/50 empty:hidden"}>
            {collapsedContent}
          </div>
        ) : null}
        <CollapsiblePanel>
          <div
            className={
              editor
                ? undefined
                : "border-t border-border/50 *:not-first:border-t *:not-first:border-border/50"
            }
          >
            {children}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
