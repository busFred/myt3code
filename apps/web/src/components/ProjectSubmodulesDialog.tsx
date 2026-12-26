import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { projectCloneDisplayName } from "@t3tools/contracts/projectClone";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { SourceControlSubmodule } from "@t3tools/contracts/sourceControl";
import { T, Var, part, plural, useGT } from "gt-react";
import { useState } from "react";

import { mSource as m } from "gt-react";
import {
  closeProjectSubmodulePicker,
  useProjectClone,
  useProjectSubmodulePicker,
} from "../state/projectClones";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

/** Lets the user pick which submodules of a finished clone to fetch, or skip them. */
export function ProjectSubmodulesDialog() {
  const projectRef = useProjectSubmodulePicker();
  if (projectRef === null) return null;
  return <SubmodulePicker key={scopedProjectKey(projectRef)} projectRef={projectRef} />;
}

function SubmodulePicker({ projectRef }: { projectRef: ScopedProjectRef }) {
  const gt = useGT();
  const clone = useProjectClone(projectRef);
  const submodules = clone?.submodules;
  const entries = submodules?.entries ?? [];
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(entries.map((entry) => entry.path)),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchSubmodules = useAtomCommand(sourceControlEnvironment.fetchProjectCloneSubmodules, {
    reportFailure: false,
  });

  const chosen = entries.filter((entry) => selected.has(entry.path));
  const allSelected = entries.length > 0 && chosen.length === entries.length;
  const open = clone !== null && submodules !== undefined && submodules.status !== "fetching";

  const toggle = (path: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const submit = async (paths: ReadonlyArray<string>) => {
    setSubmitting(true);
    setError(null);
    const result = await fetchSubmodules({
      environmentId: projectRef.environmentId,
      input: { projectId: projectRef.projectId, paths },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The submodules could not be fetched.`,
      );
      return;
    }
    closeProjectSubmodulePicker();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeProjectSubmodulePicker();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Choose submodules</T>
          </DialogTitle>
          <DialogDescription>
            {clone
              ? gt`${plural(
                  { count: entries.length },
                  {
                    one: part`${{ name: projectCloneDisplayName(clone) }} has ${{ count: entries.length }} submodule. Fetch it, or skip it.`,
                    other: part`${{ name: projectCloneDisplayName(clone) }} has ${{ count: entries.length }} submodules. Pick the ones to fetch.`,
                  },
                )}`
              : null}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {submodules?.status === "failed" && submodules.error ? (
            <p className="text-destructive-foreground text-sm">
              <T>
                Fetching submodules failed: <Var>{submodules.error}</Var>
              </T>
            </p>
          ) : null}
          <div className="rounded-md border">
            <label className="flex cursor-pointer items-center gap-2 border-b bg-muted/40 px-2.5 py-1.5 text-sm">
              <Checkbox
                checked={allSelected}
                indeterminate={chosen.length > 0 && !allSelected}
                disabled={submitting}
                onCheckedChange={(checked) =>
                  setSelected(
                    checked ? new Set(entries.map((entry) => entry.path)) : new Set<string>(),
                  )
                }
              />
              <span className="min-w-0 flex-1 font-medium">
                <T>Select all</T>
              </span>
              <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                {gt`${{ selected: chosen.length }} of ${{ total: entries.length }}`}
              </span>
            </label>
            <div className="max-h-72 overflow-y-auto">
              {entries.map((entry) => (
                <SubmoduleRow
                  key={entry.path}
                  entry={entry}
                  checked={selected.has(entry.path)}
                  disabled={submitting}
                  onCheckedChange={(checked) => toggle(entry.path, checked)}
                />
              ))}
            </div>
          </div>
          {error ? <p className="text-destructive-foreground text-sm">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => void submit([])}
          >
            <T context="button, fetches no submodules">Skip</T>
          </Button>
          <Button
            type="button"
            disabled={submitting || chosen.length === 0}
            onClick={() => void submit(chosen.map((entry) => entry.path))}
          >
            {submitting
              ? gt`Starting…`
              : gt`${plural(
                  { count: chosen.length },
                  {
                    one: part`Fetch ${{ count: chosen.length }} submodule`,
                    other: part`Fetch ${{ count: chosen.length }} submodules`,
                  },
                )}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function SubmoduleRow({
  entry,
  checked,
  disabled,
  onCheckedChange,
}: {
  entry: SourceControlSubmodule;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b has-disabled:cursor-not-allowed has-disabled:opacity-64">
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs">{entry.path}</span>
        {entry.url ? (
          <span className="truncate text-muted-foreground text-xs">{entry.url}</span>
        ) : null}
      </span>
      {entry.name !== entry.path ? (
        <span className="max-w-40 shrink-0 truncate text-muted-foreground text-xs">
          {entry.name}
        </span>
      ) : null}
    </label>
  );
}
