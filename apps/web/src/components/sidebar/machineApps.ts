import type { MachineAppUpdateResult } from "@t3tools/client-runtime/state/machineAppUpdate";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { DesktopAppReport, DesktopAppUpdateStage } from "@t3tools/contracts/desktopAppUpdate";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentAtomList } from "~/state/environmentAtomList";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { resolveVersionMismatch } from "~/versionSkew";
import { canUpdateServer } from "../ServerUpdateAction";

const CONFIG_TIMEOUT_MS = 30_000;

const reportAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.desktopApp({ environmentId, input: {} });

/** What each server says about the desktop app beside it; undefined where nobody can ask. */
export const machineAppReportsAtom = environmentAtomList(
  "web-machine-app-reports",
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): DesktopAppReport | null | undefined => {
      const config = get(serverEnvironment.configValueAtom(environmentId));
      if (
        config?.environment.capabilities.machineAppUpdate !== true ||
        !canUpdateServer(get(environmentSession.sessionStateAtom(environmentId)))
      ) {
        return undefined;
      }
      return Option.getOrUndefined(AsyncResult.value(get(reportAtom(environmentId))));
    }),
  ),
);

/** Asks again, for a user who opens the update window now. */
export function refreshMachineAppReports(
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly desktopApp?: DesktopAppReport | null;
  }>,
): void {
  for (const { environmentId, desktopApp } of machines) {
    if (desktopApp !== undefined) appAtomRegistry.refresh(reportAtom(environmentId));
  }
}

/**
 * Brings the desktop app on a server's machine to `version`, which the server runs by now. An
 * older server knows nothing of its app, so its new version is the first that can be asked.
 */
export async function updateAppOnMachine(
  environmentId: EnvironmentId,
  version: string,
  onStage: (stage: DesktopAppUpdateStage) => void,
): Promise<MachineAppUpdateResult> {
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const isBack = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: configAtom,
    predicate: (value) =>
      value !== null && resolveVersionMismatch(value.environment.serverVersion, version) === null,
    timeoutMs: CONFIG_TIMEOUT_MS,
  });
  const config = appAtomRegistry.get(configAtom);
  if (!isBack || config === null) {
    return { status: "failed", reason: "The server did not come back in time. Try again." };
  }
  if (config.environment.capabilities.machineAppUpdate !== true) return { status: "none" };
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateMachineApp, {
    environmentId,
    serverVersion: config.environment.serverVersion,
    onStage,
  });
  appAtomRegistry.refresh(reportAtom(environmentId));
  return AsyncResult.isSuccess(result)
    ? result.value
    : { status: "failed", reason: "The update was stopped. Try again." };
}
