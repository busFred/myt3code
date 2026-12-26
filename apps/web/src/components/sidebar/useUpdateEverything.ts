import { getMessages, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { cliReleaseChannelOf, desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { APP_VERSION } from "~/branding";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isElectron } from "~/env";
import { useEnvironments } from "~/state/environments";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { npmReleaseAtom } from "~/state/npmRelease";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import { environmentSessionStatesAtom } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  getProviderUpdateRunOutcome,
  type ProviderUpdateRunOutcome,
} from "@t3tools/client-runtime/provider-update-all";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { canUpdateServer, type ServerUpdateOutcome, useServerUpdate } from "../ServerUpdateAction";
import {
  type ChannelSwitchRelease,
  closeFinishedUpdateRun,
  collectChannelSwitchTargets,
  collectRestartingMachines,
  collectUpdateEverythingResult,
  describeUpdateEverything,
  finishMachineProviders,
  machineProviderFailure,
  planUpdateEverything,
  runUpdateEverything,
  type UpdateChoice,
  type UpdateRunMachine,
} from "./updateEverything.logic";
import { machineAppReportsAtom } from "./machineApps";
import {
  clearSavedUpdateEverythingResult,
  type MachineAppOutcome,
  saveUpdateEverythingResult,
  setUpdateEverythingRun,
  settleUpdateRunMachine,
  showUpdateEverythingResult,
  updateMachineAppInRun,
  waitForServerUpdateHandoff,
  waitForUpdateRestart,
} from "./updateEverythingRun";

const UPDATE_RESTART_DELAY_MS = 5_000;

/** Servers this desktop app runs; they update with it. */
export function isHostedByThisApp(
  environment: ReturnType<typeof useEnvironments>["environments"][number],
) {
  return (
    isElectron &&
    (environment.entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(environment.entry.target))
  );
}

export type ReportLocalUpdateError = (title: string, description: string) => void;

const noRegistryLookupAtom = Atom.make(AsyncResult.initial<null>());

/**
 * `channelSwitch` makes the run move the fleet to that release's track instead of updating it.
 * `lookUpNewest` asks the registry for the newest release while the confirm dialog is open, so
 * servers get the build this app's download will resolve, not the one its last check found.
 * `choice` narrows what is listed and run; `hasUpdates`, `summary`, and `kinds` stay about all of it.
 */
export function useUpdateEverything(
  localUpdateVersion: string | null,
  channelSwitch?: ChannelSwitchRelease,
  lookUpNewest = false,
  choice: UpdateChoice | null = null,
) {
  const { environments } = useEnvironments();
  const resolve = useMessages();
  const environmentIds = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const sessionStates = useAtomValue(environmentSessionStatesAtom(environmentIds));
  const updateStates = useAtomValue(environmentUpdateStatesAtom(environmentIds));
  const appReports = useAtomValue(machineAppReportsAtom(environmentIds));
  const machines = environments.map((environment, index) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    serverConfig: environment.serverConfig,
    connected: environment.connection.phase === "connected",
    connectionError: connectionErrorText(environment.connection, resolve),
    turnedOff: !environment.entry.enabled,
    hostedByThisApp: isHostedByThisApp(environment),
    canMaintain: canUpdateServer(sessionStates[index]!),
    updateState: updateStates[index]!,
    ...(appReports[index] === undefined ? {} : { desktopApp: appReports[index] }),
  }));
  // Servers follow the registry only when this app has an update too, so only a user who leaves
  // the app out moves them ahead of it. Preview builds have no registry track. A managed fleet can
  // install from an update mirror that trails the registry, so it keeps the version this app found.
  const registry = useAtomValue(
    lookUpNewest &&
      localUpdateVersion !== null &&
      cliReleaseChannelOf(APP_VERSION) !== "preview" &&
      machines.every((machine) => machine.serverConfig?.managedPolicy === undefined)
      ? npmReleaseAtom(desktopUpdateChannelOf(APP_VERSION))
      : noRegistryLookupAtom,
  );
  const providerUpdates = useProviderUpdates();
  const updateServer = useServerUpdate();
  const stageServerUpdate = useAtomCommand(serverEnvironment.stageServerUpdate, {
    reportFailure: false,
  });

  const planChannelSwitch = (release: ChannelSwitchRelease) => {
    const { targets: servers, skipped } = collectChannelSwitchTargets(machines, release, resolve);
    // Track-only hosts save a setting and restart nothing, so they are neither listed nor counted.
    const moving = servers.filter((server) => server.trackOnly !== true);
    const plan = {
      apps: [],
      localVersion: localUpdateVersion,
      localMachines: machines.filter((machine) => machine.hostedByThisApp),
      servers: moving,
      skipped,
      // A track switch moves app and servers only; provider updates stay a separate choice.
      providerMachines: [],
    };
    return {
      ...plan,
      ...describeUpdateEverything(plan, resolve),
      servers,
      restarts: collectRestartingMachines(machines, moving, localUpdateVersion !== null),
      kinds: [],
      hasUpdates: servers.length > 0,
    };
  };
  const { servers, apps, providerMachines, localVersion, ...view } = channelSwitch
    ? planChannelSwitch(channelSwitch)
    : planUpdateEverything(
        {
          machines,
          appVersion: APP_VERSION,
          localUpdateVersion,
          registryVersion: AsyncResult.isSuccess(registry)
            ? (registry.value?.version ?? null)
            : null,
          providerMachines: providerUpdates.machines,
          choice,
        },
        resolve,
      );

  return {
    machines,
    ...view,
    /** Whether this app itself updates in the run. */
    updatesApp: localVersion !== null,
    updatesServers: servers.length > 0,
    run: async ({
      downloadLocal: downloadApp,
      resolveInstallVersion,
      installLocal: installApp,
    }: {
      downloadLocal?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
      resolveInstallVersion?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
      installLocal?: (reportError: ReportLocalUpdateError, version: string) => Promise<boolean>;
    }) => {
      const updatesApp = choice === null || localVersion !== null;
      const downloadLocal = updatesApp ? downloadApp : undefined;
      const installLocal = updatesApp ? installApp : undefined;
      const localFailures: Array<string> = [];
      const reportLocalError: ReportLocalUpdateError = (title, description) => {
        localFailures.push(`${title}: ${description}`);
      };
      // A server from before rev.7 says nothing about its app, so every updated one is asked after.
      const followsApp = (server: (typeof servers)[number]) =>
        channelSwitch === undefined && server.selfUpdate === "boot-service";
      const startedAt = Date.now();
      const machinesById = new Map<UpdateRunMachine["environmentId"], UpdateRunMachine>();
      for (const machine of providerMachines) {
        machinesById.set(machine.environmentId, {
          environmentId: machine.environmentId,
          label: machine.label,
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      for (const server of servers) {
        const existing = machinesById.get(server.environmentId);
        machinesById.set(server.environmentId, {
          environmentId: server.environmentId,
          label: server.serverLabel,
          updatesProviders: existing?.updatesProviders ?? false,
          server,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
          ...(followsApp(server)
            ? { app: { version: server.targetVersion, state: "wanted" as const } }
            : {}),
        });
      }
      const appsOnly = apps.filter(({ environmentId }) =>
        servers.every((server) => server.environmentId !== environmentId),
      );
      for (const { environmentId, label, version } of appsOnly) {
        machinesById.set(environmentId, {
          environmentId,
          label,
          updatesProviders: machinesById.get(environmentId)?.updatesProviders ?? false,
          server: null,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
          app: { version, state: "wanted", only: true },
        });
      }
      const installingVersion = installLocal ? localVersion : null;
      setUpdateEverythingRun(() => ({
        ...(channelSwitch ? { trackSwitch: true } : {}),
        localVersion: installingVersion,
        phase: "updating",
        restartAt: null,
        machines: Array.from(machinesById.values()),
      }));
      const providerMachineIds = providerMachines.map(({ environmentId }) => environmentId);
      const providerMachineIdSet = new Set(providerMachineIds);
      const stageableServers = servers.filter(
        (server) =>
          providerMachineIdSet.has(server.environmentId) &&
          machines.find((machine) => machine.environmentId === server.environmentId)?.serverConfig
            ?.environment.capabilities.serverUpdateStaging === true,
      );
      const providerResults = new Map<
        UpdateRunMachine["environmentId"],
        { outcomes: ProviderUpdateRunOutcome[]; failure: string | null }
      >();
      const finishedServers: Array<{ label: string; outcome: ServerUpdateOutcome }> = [];
      const appOutcomes: MachineAppOutcome[] = [];
      const acceptedApps = new Map(
        appsOnly.map(({ environmentId }) => [environmentId, Promise.withResolvers<void>()]),
      );
      const updateApp = async (
        app: { environmentId: EnvironmentId; label: string; version: string },
        serverUpdated: boolean,
      ) => {
        appOutcomes.push(
          await updateMachineAppInRun(
            app,
            {
              serverUpdated,
              providerFailure: providerResults.get(app.environmentId)?.failure ?? null,
              onAccepted: () => acceptedApps.get(app.environmentId)?.resolve(),
            },
            resolve,
          ),
        );
      };
      try {
        const outcome = await runUpdateEverything({
          prepareLocal: () =>
            downloadLocal ? downloadLocal(reportLocalError) : Promise.resolve(installingVersion),
          providerMachineIds,
          updateProviders: async (notifyMachineFinished) => {
            await providerUpdates.updateAll({
              quiet: true,
              machines: providerMachines,
              onMachineFinished(environmentId, completed) {
                const batch = completed.map((run) => getProviderUpdateRunOutcome(run, resolve));
                const failure = machineProviderFailure(batch, resolve);
                providerResults.set(environmentId, { outcomes: batch, failure });
                setUpdateEverythingRun(
                  (run) =>
                    run && {
                      ...run,
                      machines: run.machines.map((machine) =>
                        machine.environmentId === environmentId
                          ? finishMachineProviders(machine, failure)
                          : machine,
                      ),
                    },
                );
                notifyMachineFinished(environmentId);
              },
            });
            return providerMachines.flatMap(
              ({ environmentId }) => providerResults.get(environmentId)?.outcomes ?? [],
            );
          },
          ...(stageableServers.length > 0
            ? {
                stageServers: () =>
                  new Map(
                    stageableServers.map((server) => [
                      server.environmentId,
                      stageServerUpdate({
                        environmentId: server.environmentId,
                        input: { targetVersion: server.targetVersion, stageOnly: true },
                      }),
                    ]),
                  ),
              }
            : {}),
          servers: [
            ...servers.map((server) => ({
              environmentId: server.environmentId,
              server,
              app: followsApp(server)
                ? {
                    environmentId: server.environmentId,
                    label: server.serverLabel,
                    version: server.targetVersion,
                  }
                : null,
            })),
            ...appsOnly.map((app) => ({
              environmentId: app.environmentId,
              server: null,
              app,
            })),
          ],
          updateServer: async ({ environmentId, server, app }) => {
            const serverStartedAt = Date.now();
            setUpdateEverythingRun(
              (run) =>
                run && {
                  ...run,
                  machines: run.machines.map((machine) =>
                    machine.environmentId === environmentId
                      ? { ...machine, startedAt: serverStartedAt }
                      : machine,
                  ),
                },
            );
            if (server === null) return updateApp(app, false);
            const serverOutcome = await updateServer(server, { quiet: true });
            const providerFailure = providerResults.get(environmentId)?.failure ?? null;
            if (serverOutcome.status === "updated" && app !== null) {
              await updateApp(app, true);
            } else {
              settleUpdateRunMachine(
                environmentId,
                serverOutcome.status === "failed" ? serverOutcome.message : providerFailure,
                {
                  serverUpdated: serverOutcome.status !== "failed",
                  providerFailure,
                },
              );
            }
            finishedServers.push({ label: server.serverLabel, outcome: serverOutcome });
          },
          // Once its server works on an app, a restart of this one does not disturb it.
          waitForServerHandoff: ({ environmentId, server }, finished) =>
            server === null
              ? Promise.race([acceptedApps.get(environmentId)?.promise, finished])
              : waitForServerUpdateHandoff(environmentId, finished),
        });
        const result = () => {
          const collected = collectUpdateEverythingResult(
            {
              localVersion: null,
              localFailures,
              servers: finishedServers,
              providers: outcome.providers,
            },
            resolve,
          );
          return {
            ...collected,
            updatedApps: appOutcomes.filter(({ updated }) => updated).length,
            notes: appOutcomes.flatMap(({ note }) => note ?? []),
            failures: [
              ...collected.failures,
              ...appOutcomes.flatMap(({ failure }) => failure ?? []),
            ],
          };
        };
        if (
          outcome.localVersion !== null &&
          installLocal &&
          (await waitForUpdateRestart(UPDATE_RESTART_DELAY_MS))
        ) {
          setUpdateEverythingRun((run) => run && { ...run, phase: "installing", restartAt: null });
          const version = resolveInstallVersion
            ? await resolveInstallVersion(reportLocalError)
            : outcome.localVersion;
          if (version !== null) {
            saveUpdateEverythingResult({ ...result(), localVersion: version });
            if (await installLocal(reportLocalError, version)) return;
            clearSavedUpdateEverythingResult();
          }
        }
        setUpdateEverythingRun(
          (run) =>
            run &&
            closeFinishedUpdateRun({
              ...run,
              phase: "updating",
              restartAt: null,
              localVersion: null,
            }),
        );
        await Promise.all(outcome.servers);
        showUpdateEverythingResult(result(), await getMessages());
      } catch (error) {
        setUpdateEverythingRun(() => null);
        throw error;
      }
    },
  };
}
