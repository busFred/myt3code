import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { getThreadSortTimestamp, sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { foldSearchText } from "@t3tools/shared/path";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../components/ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";

const MOST_SHOWN = 60;

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** "Add a session…": every session of every machine that `isIn` does not leave out. */
export function SessionPicker({
  threads,
  isIn,
  projectOf,
  onPick,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly isIn: (thread: EnvironmentThreadShell) => boolean;
  readonly projectOf: (thread: EnvironmentThreadShell) => {
    readonly name: string;
    readonly icon: ReactNode;
  };
  readonly onPick: (threadKey: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const words = foldSearchText(query.trim()).split(/\s+/);
  const found = open
    ? sortThreads(
        threads.filter((thread) => {
          if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) return false;
          if (isIn(thread)) return false;
          const text = foldSearchText(`${thread.title} ${projectOf(thread).name}`);
          return words.every((word) => text.includes(word));
        }),
        "updated_at",
      )
    : [];
  const shown = found.slice(0, MOST_SHOWN);
  const keys = shown.map(keyOf);
  const searchLabel = gt`Search sessions`;
  return (
    <Combobox
      items={keys}
      filteredItems={keys}
      filter={null}
      autoHighlight
      value={null}
      onValueChange={(key: string | null) => {
        if (key !== null) onPick(key);
      }}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <ComboboxTrigger
        render={
          <Button type="button" size="sm" variant="ghost" className="-ms-1 justify-start">
            <PlusIcon />
            <T>Add a session…</T>
          </Button>
        }
      />
      <ComboboxPopup align="start" className="w-96">
        <ComboboxSearchInput
          placeholder={searchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxList scrollAreaClassName="max-h-72">
          {shown.map((thread, index) => {
            const { name, icon } = projectOf(thread);
            const at = getThreadSortTimestamp(thread, "updated_at");
            return (
              <ComboboxItem key={keys[index]} index={index} value={keys[index]}>
                {icon}
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {thread.title}
                  <span className="text-xs text-muted-foreground"> · {name}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {Number.isFinite(at)
                    ? formatRelativeTimeLabel(new Date(at).toISOString(), m)
                    : null}
                </span>
              </ComboboxItem>
            );
          })}
          {shown.length === 0 ? (
            <p className="p-2 text-sm text-muted-foreground">
              <T>No session found. Sessions of ticked projects are already in.</T>
            </p>
          ) : null}
          {found.length > shown.length ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              <T>Type to find older sessions.</T>
            </p>
          ) : null}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
