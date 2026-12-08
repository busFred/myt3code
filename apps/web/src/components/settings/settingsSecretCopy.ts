import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerSettings } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironment, useEnvironments } from "../../state/environments";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { toastManager } from "../ui/toast";
import { confirmSecretCopy } from "./secretCopyDialog";
import {
  canSendSecrets,
  reportSecretCopy,
  type SecretCopyItem,
  type SecretCopyOutcome,
  type SecretCopyTarget,
} from "./secretCopy.logic";

/** A machine a saved key could go to, with its settings to tell whether it has the owner of one. */
export interface SecretCopyCandidate extends SecretCopyTarget {
  readonly settings: ServerSettings;
}

/**
 * The other connected machines that `sourceEnvironmentId` could send a saved key to, or
 * `undefined` when it cannot send any: its server lacks the route, linked environments are off,
 * this client lacks either scope, or there is no other machine. Nothing renders then.
 */
export function useSecretCopyCandidates(
  sourceEnvironmentId: EnvironmentId | null,
): ReadonlyArray<SecretCopyCandidate> | undefined {
  const { environments } = useEnvironments();
  const permitted = useAtomValue(
    peerLinkEnvironment.copySecret.permissionAtom(sourceEnvironmentId),
  );
  const source = environments.find(({ environmentId }) => environmentId === sourceEnvironmentId);
  if (!permitted || !canSendSecrets(source?.serverConfig ?? null)) return undefined;
  const candidates = environments.flatMap(({ environmentId, label, connection, serverConfig }) =>
    environmentId === sourceEnvironmentId ||
    connection.phase !== "connected" ||
    serverConfig === null
      ? []
      : [{ environmentId, label, settings: serverConfig.settings }],
  );
  return candidates.length > 0 ? candidates : undefined;
}

/** Whether a handler may offer to send keys from `sourceEnvironmentId` right now. */
export function readSecretCopyAvailable(sourceEnvironmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(peerLinkEnvironment.copySecret.permissionAtom(sourceEnvironmentId)) &&
    canSendSecrets(readEnvironment(sourceEnvironmentId)?.serverConfig ?? null)
  );
}

const uniqueLabels = (labels: ReadonlyArray<string>) => [...new Set(labels)];

/** Every machine once, by id, so two machines with the same name both show. */
const dialogTargets = (targets: ReadonlyArray<SecretCopyTarget>) =>
  [...new Map(targets.map(({ environmentId, label }) => [environmentId, label] as const))].map(
    ([id, label]) => ({ id, label }),
  );

/** Sends each key to each machine, one request per pair. The answers carry no value. */
export async function sendSecretCopies(
  sourceEnvironmentId: EnvironmentId,
  pairs: ReadonlyArray<{ readonly target: SecretCopyTarget; readonly item: SecretCopyItem }>,
  replace: boolean,
): Promise<ReadonlyArray<SecretCopyOutcome>> {
  return Promise.all(
    pairs.map(async ({ target, item }): Promise<SecretCopyOutcome> => {
      const result = await runAtomCommand(
        appAtomRegistry,
        peerLinkEnvironment.copySecret,
        {
          environmentId: sourceEnvironmentId,
          input: {
            targetEnvironmentId: target.environmentId,
            slot: item.slot,
            ...(replace ? { replace: true } : {}),
          },
        },
        { label: "copy saved key", reportFailure: false, reportDefect: false },
      );
      return {
        target,
        item,
        result: result._tag === "Success" ? result.value : { outcome: "refused", reason: "failed" },
      };
    }),
  );
}

/**
 * Tells the user what happened to each key. `extraLines` are other things that did not copy in the
 * same action, so one toast covers it. A machine that holds its own key gets a Replace button.
 */
export function showSecretCopyResult(
  sourceEnvironmentId: EnvironmentId,
  outcomes: ReadonlyArray<SecretCopyOutcome>,
  extra?: { readonly lines: ReadonlyArray<string>; readonly type: "warning" | "error" },
) {
  const report = reportSecretCopy(outcomes);
  const lines = [...(extra?.lines ?? []), ...report.lines];
  if (lines.length === 0) {
    if (report.copiedTo.length > 0) {
      toastManager.add({
        type: "success",
        title: m(msg`Copied the saved key to ${{ machines: report.copiedTo.join(", ") }}`),
      });
    }
    return;
  }
  const id = toastManager.add({
    type: extra?.type ?? "warning",
    title: m(msg`Not everything was copied`),
    description: lines.join("\n"),
    ...(report.replaceable.length > 0
      ? {
          timeout: 0,
          actionProps: {
            children: m(msg("Replace")),
            onClick: () => {
              toastManager.close(id);
              void replaceSecretCopies(sourceEnvironmentId, report.replaceable);
            },
          },
        }
      : {}),
  });
}

/** Sends the keys again over the ones the machines already hold, once the user says so a second time. */
async function replaceSecretCopies(
  sourceEnvironmentId: EnvironmentId,
  held: ReadonlyArray<SecretCopyOutcome>,
) {
  const confirmed = await confirmSecretCopy({
    targets: dialogTargets(held.map(({ target }) => target)),
    items: uniqueLabels(held.map(({ item }) => item.label)),
    replace: true,
    sourceLabel: readEnvironment(sourceEnvironmentId)?.label ?? "",
  });
  if (!confirmed) return;
  showSecretCopyResult(
    sourceEnvironmentId,
    await sendSecretCopies(sourceEnvironmentId, held, true),
  );
}

/** The whole action for a row that holds only saved keys: ask, send, report. */
export async function copySavedSecrets(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly items: ReadonlyArray<SecretCopyItem>;
  readonly targets: ReadonlyArray<SecretCopyTarget>;
}) {
  const { sourceEnvironmentId, items, targets } = input;
  const confirmed = await confirmSecretCopy({
    targets: dialogTargets(targets),
    items: uniqueLabels(items.map(({ label }) => label)),
    replace: false,
  });
  if (!confirmed) return;
  showSecretCopyResult(
    sourceEnvironmentId,
    await sendSecretCopies(
      sourceEnvironmentId,
      targets.flatMap((target) => items.map((item) => ({ target, item }))),
      false,
    ),
  );
}
