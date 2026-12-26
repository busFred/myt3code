import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import {
  type FinishedClone,
  openAddProjectToMachine,
} from "../components/AddProjectToMachineDialog";
import { toastManager } from "../components/ui/toast";
import { stackedThreadToast } from "../components/ui/toastHelpers";
import {
  type ComposerThreadTarget,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
} from "../composerDraftStore";
import { basenameOfPath } from "../pierre-icons";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { filesystemEnvironment } from "../state/filesystem";
import { holdMentionPlace } from "./mentionPlace";
import type { TextRange } from "./mentionPlace.logic";
import { joinedPath } from "./joinedPath";

/** A mention in the draft it was typed in. */
export interface DraftMention {
  readonly target: ComposerThreadTarget;
  readonly prompt: string;
  readonly range: TextRange;
}

/** By `<machine> <project key>`. Its files are offered again when the clone has ended. */
const useBeingAdded = create<ReadonlySet<string>>(() => new Set());
const addingKey = (environmentId: EnvironmentId, projectKey: string) =>
  `${environmentId} ${projectKey}`;

export function useProjectsBeingAdded(environmentId: EnvironmentId): ReadonlySet<string> {
  const added = useBeingAdded();
  const prefix = addingKey(environmentId, "");
  return new Set(
    [...added].flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : [])),
  );
}

/** A new chat can move to another machine before its first message. */
function draftMachine(target: ComposerThreadTarget): EnvironmentId | undefined {
  const live = resolveLiveComposerDraftTarget(target);
  if (live === null) return undefined;
  return typeof live === "string"
    ? useComposerDraftStore.getState().getDraftSession(live)?.environmentId
    : live.environmentId;
}

/**
 * Asks to add the project to this machine, and then puts the file's path here where the mention
 * stands. The clone can take minutes, so it holds on to the draft and not to a composer or window.
 */
export function addMentionedProject(
  input: DraftMention & {
    /** The machine the chat runs on. */
    readonly environmentId: EnvironmentId;
    readonly project: EnvironmentProject;
    readonly projectKey: string;
    /** Below the project's folder, with `/`. */
    readonly path: string;
    readonly reason: string;
  },
): void {
  const { environmentId, project, path } = input;
  const place = holdMentionPlace(input.target, input.prompt, input.range);
  const key = addingKey(environmentId, input.projectKey);
  useBeingAdded.setState((keys) => new Set(keys).add(key), true);
  const end = async (clone: FinishedClone | null) => {
    if (clone !== null) await insertFile(clone);
    place.release();
    useBeingAdded.setState((keys) => new Set([...keys].filter((other) => other !== key)), true);
  };
  const insertFile = async ({ cwd, subdirectory }: FinishedClone) => {
    const file = joinedPath(cwd, subdirectory === "" ? path : `${subdirectory}/${path}`);
    const metadata = await executeAtomQuery(
      appAtomRegistry,
      filesystemEnvironment.getMetadata({ environmentId, input: { paths: [file] } }),
      { label: "Find mentioned file", reportFailure: false, refresh: true },
    );
    const isMissing = metadata._tag === "Success" && metadata.value.entries[0] == null;
    const isInserted =
      metadata._tag === "Success" &&
      !isMissing &&
      draftMachine(input.target) === environmentId &&
      (await place.replace(serializeComposerFileLink(file)));
    if (isInserted) return;
    const m = await getMessages();
    const name = basenameOfPath(path);
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: isMissing
          ? m(msg`${{ name }} is not in the new copy of ${{ project: project.title }}`)
          : m(msg`${{ name }} was not added to your message`),
        description: isMissing
          ? m(msg("It may never have been pushed. Your message is as you left it."))
          : metadata._tag === "Success"
            ? m(msg("The text with @ was sent, changed or removed. Type @ to pick the file again."))
            : m(msg("The new copy could not be read. Type @ to pick the file again.")),
        data: { hideCopyButton: true },
      }),
    );
  };
  openAddProjectToMachine({
    projectRef: scopeProjectRef(project.environmentId, project.id),
    targetEnvironmentId: environmentId,
    inBackground: { reason: input.reason, onEnd: (clone) => void end(clone) },
  });
}
