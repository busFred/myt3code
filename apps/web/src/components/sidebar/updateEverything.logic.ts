import { providerUpdateName } from "@t3tools/client-runtime/provider-update-all";
import {
  managedNightlyDeniedMessage,
  managedUpdatesDenial,
} from "@t3tools/client-runtime/contract-labels";
import type { ServerUpdateState } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSelfUpdateCapability } from "@t3tools/contracts/environment";
import type { DesktopUpdateChannel } from "@t3tools/contracts/ipc";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { cliReleaseChannelOf, desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { getLocale, type M, mSource, msg, plural, part } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import {
  resolveServerSelfUpdateCapability,
  resolveVersionMismatch,
  supportsDesktopAppUpdate,
} from "~/versionSkew";
import {
  countUpdatedProviders,
  type ProviderUpdateRunOutcome,
} from "@t3tools/client-runtime/provider-update-all";
import type { DesktopAppReport, DesktopAppUpdateStage } from "@t3tools/contracts/desktopAppUpdate";
import { compareT3Versions } from "@t3tools/shared/semver";
import type { ServerUpdateOutcome, ServerUpdateTarget } from "../ServerUpdateAction";
import { type MachineAppUpdate, type MachineAppByHand, planMachineApps } from "./machineApps.logic";

export interface UpdateEverythingMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverConfig: {
    readonly environment: ServerConfig["environment"];
    readonly settings: Pick<ServerConfig["settings"], "continueThreadsAfterServerUpdate">;
    readonly managedPolicy?: ServerConfig["managedPolicy"];
  } | null;
  readonly connected: boolean;
  /** Why the connection is down, when it says, in the active language. */
  readonly connectionError?: string | null;
  /** The saved connection is switched off in Settings, so it never connects. */
  readonly turnedOff?: boolean;
  readonly hostedByThisApp: boolean;
  readonly canMaintain: boolean;
  readonly updateState: ServerUpdateState;
  /** The desktop app installed beside its background service; absent while nobody asked yet. */
  readonly desktopApp?: DesktopAppReport | null;
}

export interface RestartingMachine {
  readonly environmentId: EnvironmentId;
  readonly continuesThreads: boolean;
}

export function collectRestartingMachines(
  machines: ReadonlyArray<UpdateEverythingMachine>,
  servers: ReadonlyArray<Pick<ServerUpdateTarget, "environmentId">>,
  installsLocal: boolean,
): RestartingMachine[] {
  const updated = new Set(servers.map((server) => server.environmentId));
  return machines.flatMap((machine) => {
    const config = machine.serverConfig;
    if (
      config === null ||
      !machine.connected ||
      !(updated.has(machine.environmentId) || (installsLocal && machine.hostedByThisApp))
    ) {
      return [];
    }
    return [
      {
        environmentId: machine.environmentId,
        continuesThreads: config.settings.continueThreadsAfterServerUpdate === true,
      },
    ];
  });
}

export interface SkippedMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly reason: string;
}

// Desktop servers without the desktop control fd (older apps, WSL backends: wsl.exe cannot pass
// fds) cannot be updated from here, and their desktop app is not necessarily the stale part.
const UPDATE_ON_THAT_MACHINE = msg("update T3 Code on that machine");

/** The registry can know a release this app's own check has not found yet. Only a newer release on
 * the app's track raises the version servers move to. */
export function resolveFleetTargetVersion(
  appTarget: string,
  registryVersion: string | null,
): string {
  return registryVersion !== null &&
    cliReleaseChannelOf(registryVersion) === cliReleaseChannelOf(appTarget) &&
    compareT3Versions(registryVersion, appTarget) > 0
    ? registryVersion
    : appTarget;
}

/** Skip current and app-hosted servers; the latter update with the app and would relaunch mid-run.
 * Desktop-managed servers use their own feed. Each server's updater checks that it can install the
 * release before it restarts, so no registry precheck runs here. */
export function collectServerUpdateTargets(
  machines: ReadonlyArray<UpdateEverythingMachine>,
  targetVersion: string,
  resolve: MessageResolver = mSource,
): {
  readonly targets: ServerUpdateTarget[];
  readonly skipped: SkippedMachine[];
} {
  const targets: ServerUpdateTarget[] = [];
  const skipped: SkippedMachine[] = [];
  for (const machine of machines) {
    const config = machine.serverConfig;
    if (machine.hostedByThisApp) continue;
    if (
      config !== null &&
      resolveVersionMismatch(config.environment.serverVersion, targetVersion) === null
    ) {
      continue;
    }
    const skip = (reason: string) =>
      skipped.push({ environmentId: machine.environmentId, label: machine.label, reason });
    const unavailable = unavailableReason(machine, resolve);
    if (config === null || unavailable !== null) {
      skip(unavailable ?? resolve(msg("not connected")));
      continue;
    }
    const selfUpdate = resolveServerSelfUpdateCapability(config);
    const managedDenial = managedMachineUpdateDenial(
      config,
      selfUpdate === "desktop-managed" ? undefined : targetVersion,
      resolve,
    );
    if (managedDenial !== undefined) {
      skip(managedDenial);
      continue;
    }
    const desktopAppUpdate = supportsDesktopAppUpdate(config);
    if (selfUpdate === null) {
      skip(resolve(msg("needs a manual update")));
      continue;
    }
    if (selfUpdate === "desktop-managed" && !desktopAppUpdate) {
      skip(resolve(UPDATE_ON_THAT_MACHINE));
      continue;
    }
    const serverChannel = cliReleaseChannelOf(config.environment.serverVersion);
    // A desktop app installs its own track's newest release. Nightly builds run ahead of Stable, so a
    // Nightly host behind a Stable target has something newer; a Stable host may not.
    if (
      serverChannel !== cliReleaseChannelOf(targetVersion) &&
      (selfUpdate !== "desktop-managed" || serverChannel === "stable")
    ) {
      skip(resolve(msg`on the ${{ channel: serverChannel }} channel`));
      continue;
    }
    const target: ServerUpdateTarget = {
      environmentId: machine.environmentId,
      serverLabel: machine.label,
      selfUpdate,
      installation: config.environment.capabilities.serverInstallation,
      desktopAppUpdate,
      targetVersion,
    };
    targets.push(target);
  }
  return { targets, skipped };
}

function unavailableReason(
  machine: UpdateEverythingMachine,
  resolve: MessageResolver,
): string | null {
  if (machine.turnedOff === true) {
    return resolve(
      msg({ context: "why a server update was skipped: its saved connection is off" })`turned off`,
    );
  }
  if (!machine.connected) return machine.connectionError ?? resolve(msg("not connected"));
  if (machine.serverConfig === null)
    return resolve(
      msg({
        context: "why a server update was skipped: its settings have not arrived yet",
      })`still loading`,
    );
  if (!machine.canMaintain) return resolve(msg("no permission"));
  if (machine.updateState.status === "running") return resolve(msg("already updating"));
  return null;
}

/** The latest release on the track a fleet switches to, as npm reports it. */
export interface ChannelSwitchRelease {
  readonly channel: DesktopUpdateChannel;
  readonly version: string;
  readonly databaseMigration: number | undefined;
}

/** Components pass `useMessages()` so labels follow a language switch. */
export const channelSwitchLabel = (
  channel: DesktopUpdateChannel,
  resolve: MessageResolver = mSource,
) =>
  channel === "nightly"
    ? resolve(msg({ context: "release track" })`Nightly`)
    : resolve(msg({ context: "release track" })`Stable`);

/** Stable and Nightly each build their own commits, so either can hold migrations the other lacks.
 * Crossing tracks needs proof that the target release knows every migration the database holds. */
const crossesTrack = (fromVersion: string, release: ChannelSwitchRelease) =>
  desktopUpdateChannelOf(fromVersion) !== release.channel;

type ChannelSwitchBlock = "server-predates-checks" | "release-predates-checks" | "unsupported";

function channelSwitchBlock(
  fromVersion: string,
  release: ChannelSwitchRelease,
  currentMigration: number | undefined,
): ChannelSwitchBlock | null {
  if (!crossesTrack(fromVersion, release)) return null;
  // Servers and releases from before this check report no migration number.
  if (currentMigration === undefined) return "server-predates-checks";
  if (release.databaseMigration === undefined) return "release-predates-checks";
  return currentMigration > release.databaseMigration ? "unsupported" : null;
}

function channelSwitchBlockReason(
  fromVersion: string,
  release: ChannelSwitchRelease,
  currentMigration: number | undefined,
  resolve: MessageResolver,
): string | null {
  const block = channelSwitchBlock(fromVersion, release, currentMigration);
  if (block === null) return null;
  const from = channelSwitchLabel(desktopUpdateChannelOf(fromVersion), resolve);
  const to = channelSwitchLabel(release.channel, resolve);
  const version = release.version;
  switch (block) {
    case "server-predates-checks":
      return resolve(msg`its server predates database checks; update it on ${{ from }} first`);
    case "release-predates-checks":
      return resolve(
        msg`${{ version }} predates database checks; wait for a newer ${{ to }} release`,
      );
    case "unsupported":
      return resolve(
        msg`its database has changes ${{ version }} does not support yet; stay on ${{ from }} until ${{ to }} has them`,
      );
  }
}

function localChannelSwitchBlockReason(
  fromVersion: string,
  release: ChannelSwitchRelease,
  block: ChannelSwitchBlock,
  resolve: MessageResolver,
): string {
  const from = channelSwitchLabel(desktopUpdateChannelOf(fromVersion), resolve);
  const to = channelSwitchLabel(release.channel, resolve);
  const version = release.version;
  switch (block) {
    case "server-predates-checks":
      return resolve(
        msg`This app cannot switch: its server predates database checks; update it on ${{ from }} first.`,
      );
    case "release-predates-checks":
      return resolve(
        msg`This app cannot switch: ${{ version }} predates database checks; wait for a newer ${{ to }} release.`,
      );
    case "unsupported":
      return resolve(
        msg`This app cannot switch: its database has changes ${{ version }} does not support yet; stay on ${{ from }} until ${{ to }} has them.`,
      );
  }
}

/** This app's reinstall restarts every server it hosts, so each of their databases must allow the
 * switch. `backendCount` is the desktop's own inventory: a backend still starting has no client
 * entry yet. A cached config can outlive its connection, so only a connected server's head counts.
 * With Local environment off this app runs no server, so its reinstall restarts none. */
export function localSwitchBlockReason(
  appVersion: string,
  release: ChannelSwitchRelease,
  hosted: ReadonlyArray<{
    readonly connected: boolean;
    readonly databaseMigration: number | undefined;
  }>,
  backendCount: number,
  localEnvironmentEnabled: boolean,
  resolve: MessageResolver = mSource,
): string | null {
  if (!localEnvironmentEnabled || !crossesTrack(appVersion, release)) return null;
  if (
    hosted.length === 0 ||
    hosted.length < backendCount ||
    hosted.some((server) => !server.connected)
  ) {
    return resolve(
      msg(
        "This app cannot switch: its server is not connected, so its database cannot be checked.",
      ),
    );
  }
  const block = hosted
    .map((server) => channelSwitchBlock(appVersion, release, server.databaseMigration))
    .find((reason): reason is ChannelSwitchBlock => reason !== null);
  return block === undefined
    ? null
    : localChannelSwitchBlockReason(appVersion, release, block, resolve);
}

/**
 * The server refuses these with the same message; say so before the run instead of after.
 * `targetVersion` is undefined when the server picks its own version, as desktop apps do.
 */
function managedMachineUpdateDenial(
  config: NonNullable<UpdateEverythingMachine["serverConfig"]>,
  targetVersion: string | undefined,
  resolve: MessageResolver,
): string | undefined {
  const policy = config.managedPolicy;
  return (
    managedUpdatesDenial(policy, resolve) ??
    (policy !== undefined &&
    policy.limits?.updates?.allowNightly === false &&
    targetVersion !== undefined &&
    cliReleaseChannelOf(targetVersion) !== "stable"
      ? managedNightlyDeniedMessage(policy.organization, resolve)
      : undefined)
  );
}

/** Servers move to the release; desktop-managed hosts reinstall their app on its track. A desktop
 * host already current gets a track-only request, since its saved track may still differ. */
export function collectChannelSwitchTargets(
  machines: ReadonlyArray<UpdateEverythingMachine>,
  release: ChannelSwitchRelease,
  resolve: MessageResolver = mSource,
): { readonly targets: ServerUpdateTarget[]; readonly skipped: SkippedMachine[] } {
  const targets: ServerUpdateTarget[] = [];
  const skipped: SkippedMachine[] = [];
  for (const machine of machines) {
    const config = machine.serverConfig;
    if (machine.hostedByThisApp) continue;
    const skip = (reason: string) =>
      skipped.push({ environmentId: machine.environmentId, label: machine.label, reason });
    const target = (
      selfUpdate: ServerSelfUpdateCapability,
      targetVersion: string,
    ): ServerUpdateTarget => ({
      environmentId: machine.environmentId,
      serverLabel: machine.label,
      selfUpdate,
      installation: config?.environment.capabilities.serverInstallation,
      desktopAppUpdate: config !== null && supportsDesktopAppUpdate(config),
      targetVersion,
      ...(selfUpdate === "desktop-managed" ? { channel: release.channel } : {}),
      ...(release.databaseMigration === undefined
        ? {}
        : { targetDatabaseMigration: release.databaseMigration }),
    });
    const serverVersion = config?.environment.serverVersion;
    const sameTrack = serverVersion !== undefined && isOnTrack(serverVersion, release.channel);
    if (
      config !== null &&
      sameTrack &&
      resolveVersionMismatch(serverVersion, release.version) === null
    ) {
      const move = trackSwitchMove(config, true, resolve);
      if (
        !("skip" in move) &&
        move.selfUpdate === "desktop-managed" &&
        unavailableReason(machine, resolve) === null &&
        managedMachineUpdateDenial(config, release.version, resolve) === undefined
      ) {
        targets.push({ ...target(move.selfUpdate, serverVersion), trackOnly: true });
      }
      continue;
    }
    const unavailable = unavailableReason(machine, resolve);
    if (config === null || serverVersion === undefined || unavailable !== null) {
      skip(unavailable ?? resolve(msg("not connected")));
      continue;
    }
    const managedDenial = managedMachineUpdateDenial(config, release.version, resolve);
    if (managedDenial !== undefined) {
      skip(managedDenial);
      continue;
    }
    const move = trackSwitchMove(config, sameTrack, resolve);
    if ("skip" in move) {
      skip(move.skip);
      continue;
    }
    const blocked = channelSwitchBlockReason(
      serverVersion,
      release,
      config.environment.databaseMigration,
      resolve,
    );
    if (blocked !== null) {
      skip(blocked);
      continue;
    }
    // Service launchers only accept newer versions, so leaving for an older release is manual.
    if (
      move.selfUpdate === "boot-service" &&
      compareT3Versions(release.version, serverVersion) <= 0
    ) {
      skip(
        resolve(
          msg`run \`${{ command: `t3 update --channel ${release.channel === "nightly" ? "nightly" : "stable"} --allow-downgrade` }}\` there`,
        ),
      );
      continue;
    }
    targets.push(target(move.selfUpdate, release.version));
  }
  return { targets, skipped };
}

/** A remote host on the other track that a switch can still move, for retrying a partial switch. */
export function awaitsTrackSwitch(
  machine: Pick<UpdateEverythingMachine, "serverConfig" | "hostedByThisApp">,
  channel: DesktopUpdateChannel,
  m: M,
): boolean {
  const config = machine.serverConfig;
  return (
    !machine.hostedByThisApp &&
    config !== null &&
    !isOnTrack(config.environment.serverVersion, channel) &&
    !("skip" in trackSwitchMove(config, false, m))
  );
}

function isOnTrack(version: string, channel: DesktopUpdateChannel): boolean {
  return cliReleaseChannelOf(version) !== "preview" && desktopUpdateChannelOf(version) === channel;
}

/** How a switch moves a host, or why it never can from here, whatever the release. */
function trackSwitchMove(
  config: NonNullable<UpdateEverythingMachine["serverConfig"]>,
  sameTrack: boolean,
  resolve: MessageResolver,
): { readonly selfUpdate: ServerSelfUpdateCapability } | { readonly skip: string } {
  if (cliReleaseChannelOf(config.environment.serverVersion) === "preview") {
    return { skip: resolve(msg("runs a preview build")) };
  }
  const selfUpdate = resolveServerSelfUpdateCapability(config);
  if (selfUpdate === null) return { skip: resolve(msg("needs a manual update")) };
  if (selfUpdate !== "desktop-managed") return { selfUpdate };
  if (config.environment.capabilities.desktopAppChannelSwitch !== true) {
    return {
      skip: resolve(
        sameTrack ? UPDATE_ON_THAT_MACHINE : msg("change the update track on that machine"),
      ),
    };
  }
  // Squirrel.Mac renames the bundle for the new track and then cannot relaunch it.
  if (!sameTrack && config.environment.platform.os === "darwin") {
    return { skip: resolve(msg("switch the Mac app on that Mac")) };
  }
  return { selfUpdate };
}

export interface UpdateEverythingSteps<
  Providers,
  Server extends { readonly environmentId: EnvironmentId },
  ServerResult,
> {
  readonly prepareLocal: () => Promise<string | null>;
  readonly providerMachineIds: ReadonlyArray<EnvironmentId>;
  readonly updateProviders: (
    onMachineFinished: (environmentId: EnvironmentId) => void,
  ) => Promise<Providers>;
  readonly stageServers?: () => ReadonlyMap<EnvironmentId, Promise<unknown>>;
  readonly servers: ReadonlyArray<Server>;
  readonly updateServer: (server: Server) => Promise<ServerResult>;
  readonly waitForServerHandoff?: (
    server: Server,
    finished: Promise<ServerResult>,
  ) => Promise<void>;
}

/** Each server starts as soon as its own machine's providers (and any staged download) finish.
 * Keep the prepared desktop version through server handoff so a later poll cannot substitute
 * another build during the countdown. */
export async function runUpdateEverything<
  Providers,
  Server extends { readonly environmentId: EnvironmentId },
  ServerResult,
>(
  steps: UpdateEverythingSteps<Providers, Server, ServerResult>,
): Promise<{
  readonly localVersion: string | null;
  readonly providers: Providers;
  readonly servers: ReadonlyArray<Promise<ServerResult>>;
}> {
  const staged = new Map(
    Array.from(steps.stageServers?.() ?? [], ([id, stage]) => [id, stage.catch(() => undefined)]),
  );
  const providerGates = new Map(
    steps.providerMachineIds.map((id) => [id, Promise.withResolvers<boolean>()] as const),
  );
  const serverRuns = steps.servers.map((server) => {
    const gate = providerGates.get(server.environmentId);
    const started = (async (): Promise<{ readonly finished: Promise<ServerResult> } | null> => {
      if (gate !== undefined && !(await gate.promise)) return null;
      await staged.get(server.environmentId);
      return { finished: Promise.resolve().then(() => steps.updateServer(server)) };
    })();
    const handoff = started.then(async (run) => {
      if (run === null) return;
      if (steps.waitForServerHandoff) {
        await steps.waitForServerHandoff(server, run.finished);
      } else {
        await run.finished;
      }
    });
    return { started, handoff };
  });
  const providersPromise = Promise.resolve()
    .then(() =>
      steps.updateProviders((environmentId) => {
        providerGates.get(environmentId)?.resolve(true);
      }),
    )
    .then(
      (providers) => {
        for (const gate of providerGates.values()) gate.resolve(true);
        return providers;
      },
      (error: unknown) => {
        for (const gate of providerGates.values()) gate.resolve(false);
        throw error;
      },
    );
  const localPromise = Promise.resolve().then(() => steps.prepareLocal());
  const [localOutcome, providersOutcome, handoffsOutcome] = await Promise.allSettled([
    localPromise,
    providersPromise,
    Promise.all(serverRuns.map(({ handoff }) => handoff)),
  ]);
  if (
    localOutcome.status === "rejected" ||
    providersOutcome.status === "rejected" ||
    handoffsOutcome.status === "rejected"
  ) {
    await Promise.allSettled(serverRuns.map(({ started }) => started.then((run) => run?.finished)));
    if (localOutcome.status === "rejected") throw localOutcome.reason;
    if (providersOutcome.status === "rejected") throw providersOutcome.reason;
    if (handoffsOutcome.status === "rejected") throw handoffsOutcome.reason;
  }
  const startedServers = await Promise.all(serverRuns.map(({ started }) => started));
  return {
    localVersion: localOutcome.value,
    providers: providersOutcome.value,
    servers: startedServers.flatMap((run) => (run === null ? [] : [run.finished])),
  };
}

export type UpdateRunMachineStatus =
  | "providers"
  | "waiting"
  | "downloading"
  | "restarting"
  | "updating-app"
  | "restarting-app"
  | "done"
  | "failed";

export interface UpdateRunMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly updatesProviders: boolean;
  readonly server: ServerUpdateTarget | null;
  readonly handedOffVersion: string | null;
  readonly startedAt: number;
  readonly result: "done" | "failed" | null;
  readonly failure: string | null;
  readonly providerFailure: string | null;
  /** Its desktop app, asked for once the server runs `version`. */
  readonly app?: {
    readonly version: string;
    readonly state: "wanted" | DesktopAppUpdateStage | "failed";
    /** Its server ran `version` before this run. */
    readonly only?: true;
  };
  /** What is left to do on that machine, though the update itself is done. */
  readonly note?: string;
}

export interface UpdateEverythingRun {
  /** Track switches retry through their planner, which re-checks each database. */
  readonly trackSwitch?: boolean;
  readonly localVersion: string | null;
  readonly phase: "updating" | "countdown" | "installing";
  readonly restartAt: number | null;
  readonly machines: ReadonlyArray<UpdateRunMachine>;
}

export function machineProviderFailure(
  outcomes: readonly ProviderUpdateRunOutcome[],
  resolve: MessageResolver = mSource,
): string | null {
  const failed = outcomes.find((outcome) => outcome.status === "failed");
  if (failed) return failed.line;
  return outcomes.some((outcome) => outcome.status === "interrupted")
    ? resolve(msg("Provider update interrupted"))
    : null;
}

export function finishMachineProviders(
  machine: UpdateRunMachine,
  failure: string | null,
): UpdateRunMachine {
  if (machine.server !== null || machine.app !== undefined) {
    return { ...machine, updatesProviders: false, providerFailure: failure };
  }
  return {
    ...machine,
    updatesProviders: false,
    result: failure === null ? "done" : "failed",
    failure,
  };
}

export function resolveUpdateRunMachineStatus(
  machine: UpdateRunMachine,
  serverState: ServerUpdateState,
): UpdateRunMachineStatus {
  if (machine.result !== null) return machine.result;
  if (machine.app?.state === "updating") return "updating-app";
  if (machine.app?.state === "restarting") return "restarting-app";
  if (machine.handedOffVersion !== null) return "restarting";
  if (machine.updatesProviders) return "providers";
  if (machine.server !== null && serverState.status === "running") {
    return serverState.stage === "resuming" ? "restarting" : "downloading";
  }
  return "waiting";
}

/** "current": the server already runs the target, so retrying it only settles the row. */
export type RestoredRetry = ServerUpdateTarget | "current";

/** A row restored after this app relaunched keeps only its target version, so its retry is
 * rebuilt from the server as it is now, as the dialog would. Null when there is nothing to retry. */
export function resolveRestoredRetry(
  machine: UpdateRunMachine,
  machines: ReadonlyArray<UpdateEverythingMachine>,
  m: M = mSource,
): RestoredRetry | null {
  const targetVersion = machine.handedOffVersion;
  if (machine.result !== "failed" || machine.server !== null || targetVersion === null) return null;
  const current = machines.find(({ environmentId }) => environmentId === machine.environmentId);
  if (current === undefined) return null;
  const config = current.serverConfig;
  if (
    current.connected &&
    config !== null &&
    resolveVersionMismatch(config.environment.serverVersion, targetVersion) === null
  ) {
    return "current";
  }
  return collectServerUpdateTargets([current], targetVersion, m).targets[0] ?? null;
}

export function isServerUpdateHandedOff(state: ServerUpdateState): boolean {
  return state.status === "running" && state.stage === "resuming";
}

export function closeFinishedUpdateRun(run: UpdateEverythingRun): UpdateEverythingRun | null {
  return run.phase === "updating" &&
    run.localVersion === null &&
    run.machines.every((machine) => machine.result === "done")
    ? null
    : run;
}

const UPDATE_SLOW_AFTER_MS = 3 * 60 * 1000;

export function formatUpdateElapsed(ms: number, resolve: MessageResolver = mSource): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return resolve(msg("<1m"));
  if (minutes < 60) return resolve(msg`${{ minutes }}m`);
  return resolve(msg`${{ hours: Math.floor(minutes / 60) }}h ${{ minutes: minutes % 60 }}m`);
}

export interface UpdateRunMachineView {
  readonly machine: UpdateRunMachine;
  readonly status: UpdateRunMachineStatus;
  readonly restoredRetry: RestoredRetry | null;
}

export type UpdateRunLocalState =
  | { readonly status: "downloading"; readonly percent: number | null }
  | { readonly status: "waiting" }
  | null;

export interface UpdateCapsuleView {
  readonly tone: "default" | "slow" | "failed";
  readonly label: string;
  readonly slow?: { readonly status: string; readonly elapsed: string };
  readonly action: "later" | "retry" | "dismiss" | null;
}

const isActive = (status: UpdateRunMachineStatus) => status !== "done" && status !== "failed";

export function describeUpdateCapsule(
  run: UpdateEverythingRun,
  machines: ReadonlyArray<UpdateRunMachineView>,
  local: UpdateRunLocalState,
  now: number,
  resolve: MessageResolver = mSource,
): UpdateCapsuleView {
  if (run.phase === "countdown" && run.restartAt !== null) {
    const seconds = Math.max(0, Math.ceil((run.restartAt - now) / 1000));
    return {
      tone: "default",
      label: resolve(msg`Restart in ${{ seconds }}s`),
      action: "later",
    };
  }
  if (run.phase === "installing") {
    return { tone: "default", label: resolve(msg("Restarting…")), action: null };
  }
  const active = machines.filter(({ status }) => isActive(status) && status !== "waiting");
  const slowest = active.toSorted((a, b) => a.machine.startedAt - b.machine.startedAt)[0];
  if (slowest && now - slowest.machine.startedAt >= UPDATE_SLOW_AFTER_MS) {
    return {
      tone: "slow",
      label: slowest.machine.label,
      slow: {
        status: resolve(RUN_STATUS_LABELS[slowest.status]),
        elapsed: formatUpdateElapsed(now - slowest.machine.startedAt, resolve),
      },
      action: null,
    };
  }
  const done = machines.filter(({ status }) => status === "done").length;
  if (machines.some(({ status }) => isActive(status))) {
    return {
      tone: "default",
      label: resolve(msg`${{ done }} of ${{ total: machines.length }} updated`),
      action: null,
    };
  }
  if (local?.status === "downloading") {
    return {
      tone: "default",
      label:
        local.percent === null
          ? resolve(msg("Downloading"))
          : resolve(msg`Downloading ${{ percent: Math.floor(local.percent) }}%`),
      action: null,
    };
  }
  const failed = machines.filter(({ status }) => status === "failed");
  if (failed.length > 0) {
    return {
      tone: "failed",
      label:
        failed.length === 1
          ? resolve(msg`${{ machine: failed[0]!.machine.label }} failed`)
          : resolve(
              msg`${plural(
                { count: failed.length },
                {
                  one: part`${{ count: failed.length }} failed`,
                  other: part`${{ count: failed.length }} failed`,
                },
              )}`,
            ),
      action:
        !run.trackSwitch &&
        failed.some(
          ({ machine, restoredRetry }) =>
            machine.server !== null || restoredRetry !== null || machine.app?.state === "failed",
        )
          ? "retry"
          : "dismiss",
    };
  }
  return {
    tone: "default",
    label: resolve(msg`${{ done }} of ${{ total: machines.length }} updated`),
    action: null,
  };
}

/** `msg()` strings: resolve them with `m` or `useMessages()` where they show. */
export const RUN_STATUS_LABELS: Record<UpdateRunMachineStatus, string> = {
  providers: msg("updating providers"),
  waiting: msg("waiting"),
  downloading: msg("downloading"),
  restarting: msg("restarting"),
  "updating-app": msg("updating app"),
  "restarting-app": msg("restarting app"),
  done: msg("done"),
  failed: msg("failed"),
};

export interface UpdateEverythingResult {
  readonly localVersion: string | null;
  readonly updatedServers: number;
  readonly updatedProviders: number;
  readonly updatedApps?: number;
  readonly failures: ReadonlyArray<string>;
  readonly restarting: ReadonlyArray<string>;
  /** What is left to do by hand, one line per machine. */
  readonly notes?: ReadonlyArray<string>;
}

export function collectUpdateEverythingResult(
  input: {
    readonly localVersion: string | null;
    readonly localFailures: ReadonlyArray<string>;
    readonly servers: ReadonlyArray<{
      readonly label: string;
      readonly outcome: ServerUpdateOutcome;
    }>;
    readonly providers: ReadonlyArray<ProviderUpdateRunOutcome>;
  },
  m: M,
): UpdateEverythingResult {
  return {
    localVersion: input.localVersion,
    updatedServers: input.servers.filter(({ outcome }) => outcome.status === "updated").length,
    updatedProviders: countUpdatedProviders(input.providers),
    restarting: [],
    failures: [
      ...input.localFailures.map((failure) => m(msg`This app: ${{ failure }}`)),
      ...input.servers.flatMap(({ label, outcome }) =>
        outcome.status === "failed" ? [`${label}: ${outcome.message}`] : [],
      ),
      ...input.providers.flatMap((outcome) => (outcome.status === "failed" ? [outcome.line] : [])),
    ],
  };
}

export function getUpdateEverythingToastView(
  result: UpdateEverythingResult,
  appVersion: string,
  m: MessageResolver,
): {
  readonly type: "success" | "error";
  readonly title: string;
  readonly description?: string;
} | null {
  const updated = updateTargetsSentence(
    "updated",
    {
      app: result.localVersion !== null && result.localVersion === appVersion,
      servers: result.updatedServers,
      providers: result.updatedProviders,
      apps: result.updatedApps ?? 0,
    },
    m,
  );
  const notes = result.notes ?? [];
  const machines = formatConjunctionList(result.restarting, getLocale(), m);
  const restarting =
    result.restarting.length === 0
      ? []
      : [
          m(
            msg`${plural(
              { count: result.restarting.length },
              {
                one: part`${{ machines }} is still restarting.`,
                other: part`${{ machines }} are still restarting.`,
              },
            )}`,
          ),
        ];
  if (result.failures.length === 0) {
    if (updated === null && notes.length === 0) return null;
    return {
      type: "success",
      title: updated ?? m(msg("Nothing left to update from here")),
      ...(restarting.length + notes.length === 0
        ? {}
        : { description: [...notes, ...restarting].join("\n") }),
    };
  }
  return {
    type: "error",
    title: updated === null ? m(msg("Update failed")) : updated,
    description: [...result.failures, ...notes, ...restarting].join("\n"),
  };
}

export interface UpdateEverythingPlan {
  readonly localVersion: string | null;
  /** Machines whose servers this app hosts; this app's update restarts them. */
  readonly localMachines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly servers: ReadonlyArray<
    Pick<ServerUpdateTarget, "environmentId" | "serverLabel" | "selfUpdate" | "targetVersion">
  >;
  readonly providerMachines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly candidates: ReadonlyArray<{
      readonly driver: ProviderDriverKind;
      readonly displayName?: string | undefined;
    }>;
  }>;
  readonly skipped: ReadonlyArray<SkippedMachine>;
  readonly apps?: ReadonlyArray<MachineAppUpdate>;
  readonly appsByHand?: ReadonlyArray<MachineAppByHand>;
}

export interface UpdateEverythingRow {
  readonly environmentId: EnvironmentId | null;
  readonly label: string;
  readonly app: "this-app" | "server" | "desktop-app" | "server-and-app" | "app" | null;
  /** Why its desktop app stays behind while the rest of the row updates. */
  readonly appNote?: string;
  readonly skipped: string | null;
  readonly providers: ReadonlyArray<string>;
  /** The user left this machine out; the row shows what it could update. */
  readonly leftOut?: boolean;
}

interface UpdateCounts {
  readonly app: boolean;
  readonly servers: number;
  readonly providers: number;
  readonly providerMachines?: number;
}

/** The sentence below, then the desktop apps of other machines. */
function updateTargetsSentence(
  verb: "update" | "updated",
  targets: UpdateCounts & { readonly apps: number },
  resolve: MessageResolver,
): string | null {
  const others = updateServersSentence(verb, targets, resolve);
  const { apps } = targets;
  if (apps === 0) return others;
  const machines = plural(
    { apps },
    {
      one: part`the app on ${{ apps }} machine`,
      other: part`the app on ${{ apps }} machines`,
    },
  );
  if (others !== null) return `${others}, ${resolve(msg`plus ${machines}`)}`;
  return verb === "update" ? resolve(msg`Update ${machines}`) : resolve(msg`Updated ${machines}`);
}

/** "Update this app, 2 servers, and 3 providers" as one sentence per combination; null when nothing. */
function updateServersSentence(
  verb: "update" | "updated",
  targets: UpdateCounts,
  resolve: MessageResolver,
): string | null {
  const { app, servers, providers } = targets;
  const update = verb === "update";
  if (app && servers > 0 && providers > 0) {
    return update
      ? resolve(
          msg`Update this app, ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}, and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated this app, ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}, and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        );
  }
  if (app && servers > 0) {
    return update
      ? resolve(
          msg`Update this app and ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated this app and ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}`,
        );
  }
  if (app && providers > 0) {
    return update
      ? resolve(
          msg`Update this app and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated this app and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        );
  }
  if (servers > 0 && providers > 0) {
    return update
      ? resolve(
          msg`Update ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )} and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )} and ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        );
  }
  if (app) return update ? resolve(msg("Update this app")) : resolve(msg("Updated this app"));
  if (servers > 0) {
    return update
      ? resolve(
          msg`Update ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated ${plural(
            { servers },
            {
              one: part`${{ servers }} server`,
              other: part`${{ servers }} servers`,
            },
          )}`,
        );
  }
  if (providers > 0) {
    const machines = targets.providerMachines ?? 0;
    if (update && machines > 1) {
      return resolve(
        msg`Update ${plural(
          { providers },
          {
            one: part`${{ providers }} provider`,
            other: part`${{ providers }} providers`,
          },
        )} on ${plural(
          { machines },
          {
            one: part`${{ machines }} machine`,
            other: part`${{ machines }} machines`,
          },
        )}`,
      );
    }
    return update
      ? resolve(
          msg`Update ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        )
      : resolve(
          msg`Updated ${plural(
            { providers },
            {
              one: part`${{ providers }} provider`,
              other: part`${{ providers }} providers`,
            },
          )}`,
        );
  }
  return null;
}

const providerUpdateKind = (candidate: Parameters<typeof providerUpdateName>[0]): string =>
  candidate.driver === "acpRegistry"
    ? `acpRegistry:${providerUpdateName(candidate)}`
    : candidate.driver;

/** The kind of update that moves this app and the servers, which stay on one version. */
const T3_CODE_UPDATE = "t3-code";

/** What the user picked in the confirm dialog, instead of everything. */
export interface UpdateChoice {
  /** Kinds found after the user started to choose are not in here, so they start unticked. */
  readonly kinds: ReadonlySet<string>;
  /** Null stands for this app when it runs no server. */
  readonly leftOut: ReadonlySet<EnvironmentId | null>;
}

export const toggled = <Value>(values: ReadonlySet<Value>, value: Value): ReadonlySet<Value> => {
  const next = new Set(values);
  if (!next.delete(value)) next.add(value);
  return next;
};

/** What an update run does, narrowed to `choice` when the user made one. */
export function planUpdateEverything<
  Machine extends UpdateEverythingPlan["providerMachines"][number],
>(
  {
    machines,
    appVersion,
    localUpdateVersion,
    registryVersion,
    providerMachines,
    choice,
  }: {
    readonly machines: ReadonlyArray<UpdateEverythingMachine>;
    readonly appVersion: string;
    readonly localUpdateVersion: string | null;
    readonly registryVersion: string | null;
    readonly providerMachines: ReadonlyArray<Machine>;
    readonly choice: UpdateChoice | null;
  },
  resolve: MessageResolver = mSource,
) {
  const localMachines = machines.filter((machine) => machine.hostedByThisApp);
  const isIn = (environmentId: EnvironmentId | null) => !choice?.leftOut.has(environmentId);
  const planFor = (
    localVersion: string | null,
    keeps: (environmentId: EnvironmentId | null) => boolean,
    kinds: ReadonlySet<string> | undefined,
  ) => {
    // An app that is left out does not hold the servers back: they go where it could go.
    const servers =
      kinds?.has(T3_CODE_UPDATE) === false
        ? { targets: [], skipped: [] }
        : collectServerUpdateTargets(
            machines,
            resolveFleetTargetVersion(
              localUpdateVersion ?? appVersion,
              localUpdateVersion === null ? null : registryVersion,
            ),
            resolve,
          );
    const apps =
      kinds?.has(T3_CODE_UPDATE) === false
        ? { updates: [], byHand: [] }
        : planMachineApps(machines, servers.targets);
    const plan = {
      apps: apps.updates.filter((app) => keeps(app.environmentId)),
      appsByHand: apps.byHand.filter((app) => keeps(app.environmentId)),
      localVersion: kinds?.has(T3_CODE_UPDATE) === false ? null : localVersion,
      localMachines,
      servers: servers.targets.filter((server) => keeps(server.environmentId)),
      skipped: servers.skipped.filter((machine) => keeps(machine.environmentId)),
      providerMachines: providerMachines.flatMap((machine) => {
        const candidates = machine.candidates.filter(
          (candidate) => kinds?.has(providerUpdateKind(candidate)) ?? true,
        );
        return candidates.length > 0 && keeps(machine.environmentId)
          ? [{ ...machine, candidates }]
          : [];
      }),
    };
    return { ...plan, ...describeUpdateEverything(plan, resolve) };
  };

  const everything = planFor(localUpdateVersion, () => true, undefined);
  const kinds = new Map<string, string>();
  if (
    everything.localVersion !== null ||
    everything.servers.length > 0 ||
    everything.apps.length > 0
  )
    kinds.set(T3_CODE_UPDATE, "T3 Code");
  for (const { candidates } of providerMachines)
    for (const candidate of candidates)
      kinds.set(providerUpdateKind(candidate), providerUpdateName(candidate));

  const localIds =
    localMachines.length === 0 ? [null] : localMachines.map((machine) => machine.environmentId);
  // The app's update restarts every server it hosts, so leaving one out keeps the app as it is.
  const chosen =
    choice === null
      ? everything
      : planFor(localIds.every(isIn) ? localUpdateVersion : null, isIn, choice.kinds);
  const rows =
    choice === null
      ? everything.rows
      : planFor(localUpdateVersion, () => true, choice.kinds).rows.flatMap((row) =>
          isIn(row.environmentId)
            ? chosen.rows.filter((own) => own.environmentId === row.environmentId)
            : row.app !== null || row.providers.length > 0
              ? [{ ...row, skipped: null, leftOut: true }]
              : [],
        );
  return {
    ...chosen,
    rows,
    restarts: collectRestartingMachines(machines, chosen.servers, chosen.localVersion !== null),
    kinds: Array.from(kinds, ([id, label]) => ({ id, label })),
    // An app that can only be updated by hand is named, but never keeps the button on.
    hasUpdates:
      everything.servers.length > 0 || everything.apps.length > 0 || providerMachines.length > 0,
    summary: everything.summary,
  };
}

/** One row per machine: this app's machines first, then servers, provider-only, and skipped. */
export function describeUpdateEverything(
  plan: UpdateEverythingPlan,
  resolve: MessageResolver = mSource,
): {
  readonly summary: string;
  readonly version: string | null;
  readonly providerCount: number;
  readonly rows: ReadonlyArray<UpdateEverythingRow>;
} {
  const rows = new Map<EnvironmentId | null, UpdateEverythingRow>();
  const update = (
    environmentId: EnvironmentId | null,
    label: string,
    change: Partial<UpdateEverythingRow>,
  ) => {
    const row = rows.get(environmentId) ?? {
      environmentId,
      label,
      app: null,
      skipped: null,
      providers: [],
    };
    rows.set(environmentId, { ...row, ...change });
  };
  if (plan.localVersion) {
    if (plan.localMachines.length === 0) {
      update(null, resolve(msg("This app")), { app: "this-app" });
    }
    for (const machine of plan.localMachines) {
      update(machine.environmentId, machine.label, { app: "this-app" });
    }
  }
  for (const server of plan.servers) {
    update(server.environmentId, server.serverLabel, {
      app: server.selfUpdate === "desktop-managed" ? "desktop-app" : "server",
    });
  }
  for (const app of plan.apps ?? []) {
    update(app.environmentId, app.label, {
      app: rows.get(app.environmentId)?.app === "server" ? "server-and-app" : "app",
    });
  }
  // Registry agents share one driver, so they are counted by name.
  const drivers = new Set<string>();
  for (const machine of plan.providerMachines) {
    const providers = machine.candidates.map((candidate) => {
      drivers.add(providerUpdateKind(candidate));
      return providerUpdateName(candidate);
    });
    update(machine.environmentId, machine.label, { providers });
  }
  for (const machine of plan.skipped) {
    update(machine.environmentId, machine.label, { skipped: machine.reason });
  }
  for (const { environmentId, label, reason } of plan.appsByHand ?? []) {
    if (rows.get(environmentId)?.app === "server")
      update(environmentId, label, { appNote: reason });
    else if (
      rows.get(environmentId)?.skipped === undefined ||
      rows.get(environmentId)?.skipped === null
    )
      update(environmentId, label, { skipped: resolve(msg`its app ${{ reason }}`) });
  }

  const providerCount = drivers.size;
  const summary =
    updateTargetsSentence(
      "update",
      {
        app: Boolean(plan.localVersion),
        servers: plan.servers.length,
        providers: providerCount,
        providerMachines: plan.providerMachines.length,
        apps: plan.apps?.length ?? 0,
      },
      resolve,
    ) ?? resolve(msg`Update ${{ items: "" }}`);

  return {
    summary,
    version:
      plan.localVersion ??
      plan.servers.find((server) => server.selfUpdate !== "desktop-managed")?.targetVersion ??
      plan.apps?.[0]?.version ??
      null,
    providerCount,
    rows: Array.from(rows.values()),
  };
}
