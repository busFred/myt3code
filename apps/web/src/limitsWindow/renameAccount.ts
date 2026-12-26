import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type NamedAccount, setAccountName } from "@t3tools/shared/accountNames";
import { mSource as m, msg } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { modelPreferencesFailure } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { changeEverywhereEntries } from "~/settingsWindow/everywhere/everywhereStore";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";

import { keepsItsName, renameMutation } from "./renameAccount.logic";

export interface RenameTarget extends NamedAccount {
  readonly driver?: ProviderDriverKind | undefined;
}

/**
 * Names an account wherever it shows; empty gives it back its e-mail address. One that is signed in
 * on a machine takes the name its settings have there, on every machine that has it.
 */
export async function renameAccount(target: RenameTarget, name: string): Promise<void> {
  const editable = target.instances.filter(({ environmentId }) =>
    readEnvironmentScope(environmentId, AuthProvidersManageScope),
  );
  const isOnMachines = editable.length > 0 || target.ownName !== null;
  // Also for one on a machine: a usage hub can report it after that machine is gone.
  changeEverywhereEntries((entries, now) => setAccountName(entries, target, name, now));
  if (!isOnMachines) return;
  const failures = await Promise.all(
    target.instances.map((place) => renameOnMachine(place, target.driver, name.trim())),
  );
  const lines = failures.filter((line) => line !== null);
  if (lines.length === 0) return;
  toastManager.add({
    type: "error",
    title: m(msg("Not saved on every machine")),
    description: lines.join("\n"),
  });
}

async function renameOnMachine(
  { environmentId, instanceId }: NamedAccount["instances"][number],
  driver: ProviderDriverKind | undefined,
  displayName: string,
): Promise<string | null> {
  const label = labelOf(environmentId);
  if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
    return m(msg`${{ label }}: this connection can't change accounts there.`);
  }
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (config === null) return null;
  const providerInstanceMutation = renameMutation(config, instanceId, driver, displayName);
  if (providerInstanceMutation === null) {
    return keepsItsName(config, instanceId)
      ? m(msg`${{ label }}: T3 Code there is too old to rename it, so it keeps its name there.`)
      : null;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.mutateProviderInstance,
    { environmentId, input: { patch: {}, providerInstanceMutation } },
    { reportFailure: false },
  );
  return result._tag === "Success" || isAtomCommandInterrupted(result)
    ? null
    : modelPreferencesFailure(label, result);
}

const labelOf = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId))?.entry.target
    .label ?? environmentId;
