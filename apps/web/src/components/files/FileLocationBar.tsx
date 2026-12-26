import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { projectEnvironment } from "~/state/projects";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { abbreviateHomePath, hostFolderParent, resolveHostFolder } from "./filePath";

/** Chooses the folder the file list shows: the project, home, or any folder on the machine. */
export function FileLocationBar(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The host folder on show, or null for the project. */
  readonly root: string | null;
  /** Older servers do not name it; `~/` then stays unexpanded. */
  readonly homeDirectory: string | undefined;
  readonly onRootChange: (root: string | null) => void;
}) {
  const { cwd, homeDirectory } = props;
  const gt = useGT();
  const errorId = useId();
  const listEntries = useAtomQueryRunner(projectEnvironment.listEntries, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);

  const folder = props.root ?? cwd;
  const home = resolveHostFolder("~", homeDirectory) ?? "~/";
  const parent = hostFolderParent(folder);
  const isSameFolder = (left: string, right: string) =>
    normalizeProjectPathForComparison(left) === normalizeProjectPathForComparison(right);
  const location =
    props.root === null ? "project" : isSameFolder(props.root, home) ? "home" : undefined;

  const show = (root: string | null) => {
    setDraft(null);
    setError(null);
    props.onRootChange(root);
  };
  const openFolder = async (input: string) => {
    const request = ++latestRequest.current;
    const target = resolveHostFolder(input, homeDirectory);
    if (target === null) {
      setError(gt`Enter a full path, or one that starts with ~/.`);
      return;
    }
    if (isSameFolder(target, cwd)) {
      show(null);
      return;
    }
    setError(null);
    const result = await listEntries({
      environmentId: props.environmentId,
      input: { cwd: target, directoryPath: "" },
    });
    if (latestRequest.current !== request) return;
    if (result._tag === "Success") show(target);
    else {
      setError(
        gt`Could not open ${{ folder: target }}. Check that the folder exists and that you can read it.`,
      );
    }
  };

  return (
    <div className="shrink-0 border-b border-border/60 px-2 py-1">
      <div className="flex flex-wrap items-center gap-1">
        <ToggleGroup
          aria-label={gt`Folder to browse`}
          value={location === undefined ? [] : [location]}
          onValueChange={([next]) => {
            if (next === "project") {
              latestRequest.current += 1;
              show(null);
            } else if (next === "home") void openFolder(home);
          }}
        >
          <Toggle value="project">{gt`Project`}</Toggle>
          <Toggle value="home">{gt({ context: "the user's home folder" })`Home`}</Toggle>
        </ToggleGroup>
        <div className="flex min-w-32 flex-1 items-center gap-1">
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Up one folder`}
                disabled={parent === null}
                onClick={() => {
                  if (parent !== null) void openFolder(parent);
                }}
              />
            }
            label={gt`Up one folder`}
          >
            <ArrowUpIcon className="size-3.5" />
          </SharedTooltipTrigger>
          <InputGroup variant="ghost" className="h-7 min-w-0 flex-1">
            <InputGroupInput
              data-passing-text
              type="text"
              size="sm"
              name="file-browser-folder"
              aria-label={gt`Folder path`}
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : errorId}
              autoComplete="off"
              spellCheck={false}
              value={draft ?? abbreviateHomePath(folder, homeDirectory)}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void openFolder(event.currentTarget.value);
                } else if (event.key === "Escape" && (draft !== null || error !== null)) {
                  event.preventDefault();
                  event.stopPropagation();
                  latestRequest.current += 1;
                  setDraft(null);
                  setError(null);
                }
              }}
            />
          </InputGroup>
        </div>
      </div>
      {error === null ? null : (
        <p id={errorId} role="alert" className="px-1 py-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
