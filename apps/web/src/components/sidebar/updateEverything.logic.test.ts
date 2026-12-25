import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSelfUpdateCapability } from "@t3tools/contracts/environment";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  collectChannelSwitchTargets,
  localSwitchBlockReason,
  collectServerUpdateTargets,
  describeUpdateCapsule,
  finishMachineProviders,
  machineProviderFailure,
  planUpdateEverything,
  resolveUpdateRunMachineStatus,
  resolveFleetTargetVersion,
  resolveRestoredRetry,
  runUpdateEverything,
  type UpdateChoice,
  type UpdateEverythingMachine,
  type UpdateRunMachine,
} from "./updateEverything.logic";

function machine(
  id: string,
  serverVersion: string,
  selfUpdate: ServerSelfUpdateCapability | undefined,
  overrides: Partial<UpdateEverythingMachine> = {},
): UpdateEverythingMachine {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    serverConfig: {
      environment: {
        environmentId: EnvironmentId.make(id),
        label: id,
        platform: { os: "linux", arch: "x64" },
        serverVersion,
        capabilities: {
          repositoryIdentity: true,
          ...(selfUpdate ? { serverSelfUpdate: selfUpdate } : {}),
          ...(selfUpdate === "desktop-managed"
            ? { desktopAppUpdate: true, desktopAppChannelSwitch: true }
            : {}),
        },
      },
      settings: { continueThreadsAfterServerUpdate: false },
    },
    connected: true,
    hostedByThisApp: false,
    canMaintain: true,
    updateState: { status: "idle" },
    ...overrides,
  };
}

// A desktop-mode server the desktop app cannot control, such as a WSL backend or an older app.
function withoutDesktopControl(base: UpdateEverythingMachine): UpdateEverythingMachine {
  return {
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      environment: {
        ...base.serverConfig!.environment,
        capabilities: { repositoryIdentity: true, serverSelfUpdate: "desktop-managed" },
      },
    },
  };
}

describe("resolveFleetTargetVersion", () => {
  it("moves servers to a newer release on this app's track only", () => {
    const offered = "0.1.14-nightly.20261201.5550";
    expect(resolveFleetTargetVersion(offered, "0.1.14-nightly.20261201.5564")).toBe(
      "0.1.14-nightly.20261201.5564",
    );
    expect(resolveFleetTargetVersion(offered, "0.1.14-nightly.20261201.5530")).toBe(offered);
    expect(resolveFleetTargetVersion(offered, "0.1.15")).toBe(offered);
    expect(resolveFleetTargetVersion(offered, null)).toBe(offered);
    expect(resolveFleetTargetVersion("0.1.14", "0.1.14-rev.1")).toBe("0.1.14-rev.1");
    expect(resolveFleetTargetVersion("0.1.14-rev.1", "0.1.14")).toBe("0.1.14-rev.1");
  });
});

describe("collectServerUpdateTargets", () => {
  it("updates remote servers that can move to the target and names every skipped one", () => {
    const { targets, skipped } = collectServerUpdateTargets(
      [
        machine("this-app", "0.0.40", "desktop-managed", { hostedByThisApp: true }),
        machine("service", "0.0.40", "boot-service"),
        machine("nightly-service", "0.0.49-nightly.20261001.3", "boot-service"),
        machine("other-desktop", "0.0.49-nightly.20261001.3", "desktop-managed"),
        machine("offline", "0.0.40", "boot-service", { connected: false }),
        machine("never-connected", "0.0.40", "boot-service", { serverConfig: null }),
        machine("no-scope", "0.0.40", "boot-service", { canMaintain: false }),
        machine("busy", "0.0.40", "boot-service", {
          updateState: {
            status: "running",
            stage: "downloading",
            fromVersion: "0.0.40",
            targetVersion: "0.0.50",
          },
        }),
        machine("current", "0.0.50", "boot-service"),
        machine("current-offline", "0.0.50", "boot-service", { connected: false }),
        machine("manual", "0.0.40", undefined),
        withoutDesktopControl(machine("wsl-backend", "0.0.40", "desktop-managed")),
      ],
      "0.0.50",
    );

    expect(targets.map((target) => [target.serverLabel, target.targetVersion])).toEqual([
      ["service", "0.0.50"],
      ["other-desktop", "0.0.50"],
    ]);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      ["nightly-service", "on the nightly channel"],
      ["offline", "not connected"],
      ["never-connected", "still loading"],
      ["no-scope", "no permission"],
      ["busy", "already updating"],
      ["manual", "needs a manual update"],
      ["wsl-backend", "update T3 Code on that machine"],
    ]);
  });

  it("updates servers on the release or an earlier fork revision to a later revision", () => {
    const { targets } = collectServerUpdateTargets(
      [
        machine("release", "0.1.14", "boot-service"),
        machine("rev-1", "0.1.14-rev.1", "boot-service"),
        machine("rev-2", "0.1.14-rev.2", "boot-service"),
        machine("next", "0.1.15", "boot-service"),
      ],
      "0.1.14-rev.2",
    );
    expect(targets.map((target) => target.serverLabel)).toEqual(["release", "rev-1"]);
  });
});

describe("planUpdateEverything", () => {
  const codex = { driver: ProviderDriverKind.make("codex") };
  const muse = { driver: ProviderDriverKind.make("muse") };
  const thisApp = EnvironmentId.make("this-app");
  const box = EnvironmentId.make("box");
  const plan = (choice: UpdateChoice | null) =>
    planUpdateEverything({
      machines: [
        machine("this-app", "0.0.49", "desktop-managed", { hostedByThisApp: true }),
        machine("box", "0.0.48", "boot-service"),
        machine("current", "0.0.49", "boot-service"),
        machine("offline", "0.0.48", "boot-service", { connected: false }),
      ],
      appVersion: "0.0.49",
      localUpdateVersion: "0.0.50",
      registryVersion: null,
      providerMachines: [
        { environmentId: thisApp, label: "this-app", candidates: [codex, muse] },
        { environmentId: box, label: "box", candidates: [codex] },
      ],
      choice,
    });
  const choose = (kinds: string[], leftOut: EnvironmentId[] = []) =>
    plan({ kinds: new Set(kinds), leftOut: new Set(leftOut) });

  it("updates only the kinds and machines the user left ticked", () => {
    const all = plan(null);
    expect(all.kinds.map((kind) => kind.id)).toEqual(["t3-code", "codex", "muse"]);
    expect(choose(["t3-code", "codex", "muse"])).toEqual(all);

    const providersOnly = choose(["codex"]);
    expect(providersOnly).toMatchObject({ localVersion: null, servers: [], restarts: [] });
    expect(providersOnly.skipped).toEqual([]);
    expect(providersOnly.providerMachines.map(({ candidates }) => candidates)).toEqual([
      [codex],
      [codex],
    ]);

    const serversOnly = choose(["t3-code"], [box]);
    expect(serversOnly.providerMachines).toEqual([]);
    expect(serversOnly.localVersion).toBe("0.0.50");
    expect(serversOnly.servers.map((server) => server.serverLabel)).toEqual(["current"]);
    expect(serversOnly.rows.find((row) => row.environmentId === box)).toMatchObject({
      app: "server",
      leftOut: true,
    });
    expect(serversOnly.hasUpdates).toBe(true);
  });

  it("still updates every other machine when this app is left out", () => {
    const { localVersion, servers, restarts, rows } = choose(["t3-code"], [thisApp]);
    expect(localVersion).toBeNull();
    expect(servers.map((server) => [server.serverLabel, server.targetVersion])).toEqual([
      ["box", "0.0.50"],
      ["current", "0.0.50"],
    ]);
    expect(restarts.map((restart) => restart.environmentId)).not.toContain(thisApp);
    expect(rows.filter((row) => row.app !== null).map((row) => row.leftOut === true)).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("desktop apps of other machines", () => {
  const app = (
    id: string,
    serverVersion: string,
    desktopApp: UpdateEverythingMachine["desktopApp"],
    overrides: Partial<UpdateEverythingMachine> = {},
  ) => machine(id, serverVersion, "boot-service", { ...overrides, desktopApp: desktopApp ?? null });
  const plan = (
    machines: ReadonlyArray<UpdateEverythingMachine>,
    choice: UpdateChoice | null = null,
  ) =>
    planUpdateEverything({
      machines,
      appVersion: "0.0.50",
      localUpdateVersion: null,
      registryVersion: null,
      providerMachines: [],
      choice,
    });
  const behind = { version: "0.0.49", open: false };
  const byHand = { ...behind, byHand: "needs your password there" };

  it("names what updates on each machine, and offers one whose server is current already", () => {
    const { rows, hasUpdates, kinds, restarts, summary } = plan([
      app("both", "0.0.49", behind),
      app("app-only", "0.0.50", behind),
      app("ahead-of-this-app", "0.0.51", { version: "0.0.50", open: true }),
      app("server-only", "0.0.49", null),
      app("current", "0.0.50", { version: "0.0.50", open: true }),
      app("newer-app", "0.0.50", { version: "0.0.51", open: false }),
      app("no-permission", "0.0.50", behind, { canMaintain: false }),
      app("hosted-here", "0.0.50", behind, { hostedByThisApp: true }),
    ]);
    expect(rows.map((row) => [row.label, row.app])).toEqual([
      ["both", "server-and-app"],
      ["server-only", "server"],
      ["app-only", "app"],
      ["ahead-of-this-app", "app"],
    ]);
    expect(hasUpdates).toBe(true);
    expect(kinds).toEqual([{ id: "t3-code", label: "T3 Code" }]);
    expect(restarts.map(({ environmentId }) => environmentId)).toEqual(["both", "server-only"]);
    expect(summary).toBe("Update 2 servers, plus the app on 3 machines");
  });

  it("offers an app that is behind when nothing else is", () => {
    const only = plan([app("app-only", "0.0.50", behind)]);
    expect(only).toMatchObject({ hasUpdates: true, version: "0.0.50" });
    expect(only.summary).toBe("Update the app on 1 machine");
  });

  it("names an app only a user there can update, without offering it for good", () => {
    const alone = plan([app("deb", "0.0.50", byHand)]);
    expect(alone.hasUpdates).toBe(false);
    expect(alone.rows).toMatchObject([
      { label: "deb", app: null, skipped: "its app needs your password there" },
    ]);
    expect(plan([app("deb", "0.0.49", byHand)]).rows).toMatchObject([
      { label: "deb", app: "server", appNote: "needs your password there", skipped: null },
    ]);
  });

  it("leaves apps alone with their machine, and with T3 Code", () => {
    const machines = [app("one", "0.0.50", behind), app("two", "0.0.50", behind)];
    const leftOut = plan(machines, {
      kinds: new Set(["t3-code"]),
      leftOut: new Set([EnvironmentId.make("one")]),
    });
    expect(leftOut.apps.map(({ label }) => label)).toEqual(["two"]);
    expect(leftOut.rows.map((row) => [row.label, row.leftOut === true])).toEqual([
      ["one", true],
      ["two", false],
    ]);
    expect(plan(machines, { kinds: new Set(), leftOut: new Set() }).apps).toEqual([]);
  });
});

describe("collectChannelSwitchTargets", () => {
  const NIGHTLY = "0.1.4-nightly.20261027.3796";
  const OLD_NIGHTLY = "0.1.3-nightly.20261001.3500";
  const NEWER_NIGHTLY = "0.1.4-nightly.20261020.3700";
  // What each server reports as its database's highest migration.
  const host = (
    base: UpdateEverythingMachine,
    databaseMigration: number | undefined,
    os: "linux" | "darwin" = "linux",
  ): UpdateEverythingMachine => ({
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      environment: {
        ...base.serverConfig!.environment,
        platform: { os, arch: "x64" },
        ...(databaseMigration === undefined ? {} : { databaseMigration }),
      },
    },
  });

  it("moves nightly hosts to stable only when stable knows their database", () => {
    const stable = { channel: "latest" as const, version: "0.1.3", databaseMigration: 69 };
    const { targets, skipped } = collectChannelSwitchTargets(
      [
        host(machine("this-app", NIGHTLY, "desktop-managed", { hostedByThisApp: true }), 72),
        host(machine("old-service", OLD_NIGHTLY, "boot-service"), 69),
        // Service launchers refuse older versions, even when the database allows it.
        host(machine("newer-service", NEWER_NIGHTLY, "boot-service"), 69),
        host(machine("linux-desktop", OLD_NIGHTLY, "desktop-managed"), 69),
        host(machine("new-service", NIGHTLY, "boot-service"), 72),
        host(machine("old-server", "0.1.2-nightly.20260901.3000", "boot-service"), undefined),
        host(machine("mac-desktop", OLD_NIGHTLY, "desktop-managed"), 69, "darwin"),
        host(machine("preview", "0.1.3-preview.20261026.3702", "boot-service"), 69),
        host(machine("stable", "0.1.3", "boot-service"), 69),
        host(machine("stable-desktop", "0.1.2", "desktop-managed"), 68),
        // Already current, but its saved track may still say Nightly.
        host(machine("current-desktop", "0.1.3", "desktop-managed"), 69, "darwin"),
      ],
      stable,
    );

    expect(
      targets.map((target) => [
        target.serverLabel,
        target.targetVersion,
        target.channel,
        target.trackOnly ?? false,
      ]),
    ).toEqual([
      ["old-service", "0.1.3", undefined, false],
      ["linux-desktop", "0.1.3", "latest", false],
      ["stable-desktop", "0.1.3", "latest", false],
      ["current-desktop", "0.1.3", "latest", true],
    ]);
    expect(targets.every((target) => target.targetDatabaseMigration === 69)).toBe(true);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      ["newer-service", "run `t3 update --channel stable --allow-downgrade` there"],
      [
        "new-service",
        "its database has changes 0.1.3 does not support yet; stay on Nightly until Stable has them",
      ],
      ["old-server", "its server predates database checks; update it on Nightly first"],
      ["mac-desktop", "switch the Mac app on that Mac"],
      ["preview", "runs a preview build"],
    ]);
  });

  const managedHost = (base: UpdateEverythingMachine): UpdateEverythingMachine => ({
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      managedPolicy: {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { updates: { mode: "auto", allowNightly: false } },
      },
    },
  });

  it("moves stable hosts to nightly only when nightly knows their database", () => {
    const nightly = { channel: "nightly" as const, version: NIGHTLY, databaseMigration: 72 };
    const { targets, skipped } = collectChannelSwitchTargets(
      [
        host(machine("service", "0.1.2", "boot-service"), 70),
        // A Stable tag built a migration the latest Nightly does not have yet.
        host(machine("ahead", "0.1.3", "boot-service"), 73),
        withoutDesktopControl(machine("old-desktop", "0.1.2", "desktop-managed")),
        // Already on Nightly, so it needs an update rather than a channel switch.
        withoutDesktopControl(machine("behind-desktop", OLD_NIGHTLY, "desktop-managed")),
        machine("current", NIGHTLY, "boot-service"),
        // The server refuses a track its policy rules out, so the dialog skips it up front.
        managedHost(host(machine("no-nightly", "0.1.2", "boot-service"), 70)),
      ],
      nightly,
    );

    expect(targets.map((target) => [target.serverLabel, target.targetVersion])).toEqual([
      ["service", NIGHTLY],
    ]);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      [
        "ahead",
        `its database has changes ${NIGHTLY} does not support yet; stay on Stable until Nightly has them`,
      ],
      ["old-desktop", "change the update track on that machine"],
      ["behind-desktop", "update T3 Code on that machine"],
      [
        "no-nightly",
        "Example Corp manages T3 Code updates. Only stable releases can be installed.",
      ],
    ]);
  });
});

describe("localSwitchBlockReason", () => {
  it("checks every server this app hosts, and only while connected", () => {
    const stable = { channel: "latest" as const, version: "0.1.3", databaseMigration: 69 };
    const nightly = "0.1.4-nightly.20261027.3796";

    const windows = { connected: true, databaseMigration: 69 };
    expect(localSwitchBlockReason(nightly, stable, [windows], 1, true)).toBeNull();
    // A WSL server's newer migration blocks the reinstall that would restart it.
    expect(
      localSwitchBlockReason(
        nightly,
        stable,
        [windows, { connected: true, databaseMigration: 72 }],
        2,
        true,
      ),
    ).toContain("does not support yet");
    // A WSL backend still starting has no client entry, so its database is unchecked.
    expect(localSwitchBlockReason(nightly, stable, [windows], 2, true)).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    // A cached head from a disconnected server proves nothing.
    expect(
      localSwitchBlockReason(
        nightly,
        stable,
        [{ connected: false, databaseMigration: 69 }],
        1,
        true,
      ),
    ).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    expect(localSwitchBlockReason("0.1.3", stable, [], 1, true)).toBeNull();
    // A primary backend still starting has no entry or bootstrap yet, unless Local environment is off.
    expect(localSwitchBlockReason(nightly, stable, [], 0, true)).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    expect(localSwitchBlockReason(nightly, stable, [], 0, false)).toBeNull();
  });
});

describe("runUpdateEverything", () => {
  const machineA = EnvironmentId.make("machine-a");
  const machineB = EnvironmentId.make("machine-b");
  const machineC = EnvironmentId.make("machine-c");

  it("still updates remote machines when the local download fails", async () => {
    const calls: string[] = [];
    const result = await runUpdateEverything({
      prepareLocal: async () => null,
      providerMachineIds: [machineA],
      // Never reports the machine: finishing updateProviders must still release its server.
      updateProviders: async () => {
        calls.push("providers");
      },
      servers: [{ environmentId: machineA }],
      updateServer: async () => {
        calls.push("servers");
        return "updated";
      },
    });

    expect(calls).toEqual(["providers", "servers"]);
    expect(result.localVersion).toBeNull();
    expect(await Promise.all(result.servers)).toEqual(["updated"]);
  });

  it("starts each server once its own machine's providers and staged download finish", async () => {
    const providersA = Promise.withResolvers<void>();
    const providersB = Promise.withResolvers<void>();
    const providersBReported = Promise.withResolvers<void>();
    const stageB = Promise.withResolvers<void>();
    const serverStarted = new Map(
      [machineA, machineB, machineC].map((id) => [id, Promise.withResolvers<void>()] as const),
    );
    const started: EnvironmentId[] = [];
    let settled = false;

    const run = runUpdateEverything({
      prepareLocal: async () => "0.2.0",
      providerMachineIds: [machineA, machineB],
      updateProviders: async (onMachineFinished) => {
        await Promise.all([
          providersA.promise.then(() => onMachineFinished(machineA)),
          providersB.promise.then(() => {
            onMachineFinished(machineB);
            providersBReported.resolve();
          }),
        ]);
        return "providers";
      },
      stageServers: () => new Map([[machineB, stageB.promise]]),
      servers: [
        { environmentId: machineA },
        { environmentId: machineB },
        { environmentId: machineC },
      ],
      updateServer: async ({ environmentId }) => {
        started.push(environmentId);
        serverStarted.get(environmentId)!.resolve();
        return environmentId;
      },
    }).then((outcome) => {
      settled = true;
      return outcome;
    });

    await serverStarted.get(machineC)!.promise;
    providersB.resolve();
    await providersBReported.promise;
    expect(started).toEqual([machineC]);

    stageB.reject(new Error("stage failed"));
    await serverStarted.get(machineB)!.promise;
    expect(started).toEqual([machineC, machineB]);
    expect(settled).toBe(false);

    providersA.resolve();
    const outcome = await run;
    expect(started).toEqual([machineC, machineB, machineA]);
    expect(outcome.localVersion).toBe("0.2.0");
    expect(await Promise.all(outcome.servers)).toEqual([machineA, machineB, machineC]);
  });

  it("skips gated servers and waits for started ones when provider updates fail", async () => {
    const startedB = Promise.withResolvers<void>();
    const finishB = Promise.withResolvers<void>();
    const failProviders = Promise.withResolvers<void>();
    const started: EnvironmentId[] = [];
    let bDone = false;

    const run = runUpdateEverything({
      prepareLocal: async () => null,
      providerMachineIds: [machineA],
      updateProviders: async () => {
        await failProviders.promise;
        throw new Error("providers failed");
      },
      servers: [{ environmentId: machineA }, { environmentId: machineB }],
      updateServer: async ({ environmentId }) => {
        started.push(environmentId);
        startedB.resolve();
        await finishB.promise;
        bDone = true;
        return environmentId;
      },
    }).then(
      () => null,
      (error: unknown) => ({ error, bDone }),
    );

    await startedB.promise;
    failProviders.resolve();
    // A macrotask turn lets a fail-fast rejection settle before B finishes.
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    });
    finishB.resolve();
    expect(await run).toMatchObject({ error: new Error("providers failed"), bDone: true });
    expect(started).toEqual([machineB]);
  });
});

describe("collectChannelSwitchTargets with fork revisions", () => {
  it("moves a host on the release to the fork revision Stable now offers", () => {
    const stable = { channel: "latest" as const, version: "0.1.14-rev.1", databaseMigration: 69 };
    const withMigration = (base: UpdateEverythingMachine): UpdateEverythingMachine => ({
      ...base,
      serverConfig: {
        ...base.serverConfig!,
        environment: { ...base.serverConfig!.environment, databaseMigration: 69 },
      },
    });
    const { targets, skipped } = collectChannelSwitchTargets(
      [
        withMigration(machine("release", "0.1.14", "boot-service")),
        withMigration(machine("revision", "0.1.14-rev.1", "boot-service")),
      ],
      stable,
    );
    expect(targets.map((target) => [target.serverLabel, target.targetVersion])).toEqual([
      ["release", "0.1.14-rev.1"],
    ]);
    expect(skipped).toEqual([]);
  });
});

describe("resolveRestoredRetry", () => {
  // A row the relaunched app rebuilt from its saved handoff: no target, only the version.
  const restored = (id: string): UpdateRunMachine => ({
    environmentId: EnvironmentId.make(id),
    label: id,
    updatesProviders: false,
    server: null,
    handedOffVersion: "0.1.12",
    startedAt: 0,
    result: "failed",
    failure: "Not back after 32 minutes",
    providerFailure: null,
  });

  it("rebuilds the target from the server as it is now, so the capsule offers Retry", () => {
    const retry = resolveRestoredRetry(restored("remote"), [
      machine("other", "0.1.10", "boot-service"),
      machine("remote", "0.1.10", "boot-service"),
    ]);
    expect(retry).toEqual({
      environmentId: "remote",
      serverLabel: "remote",
      selfUpdate: "boot-service",
      installation: undefined,
      desktopAppUpdate: false,
      targetVersion: "0.1.12",
    });
    const run = { localVersion: null, phase: "updating" as const, restartAt: null, machines: [] };
    const view = { machine: restored("remote"), status: "failed" as const, restoredRetry: retry };
    expect(describeUpdateCapsule(run, [view], null, 0).action).toBe("retry");
    expect(describeUpdateCapsule(run, [{ ...view, restoredRetry: null }], null, 0).action).toBe(
      "dismiss",
    );
  });

  it("retries a server still on the release a failed fork-revision update targeted", () => {
    const row = { ...restored("remote"), handedOffVersion: "0.1.14-rev.1" };
    const retry = resolveRestoredRetry(row, [machine("remote", "0.1.14", "boot-service")]);
    expect(retry).toMatchObject({ serverLabel: "remote", targetVersion: "0.1.14-rev.1" });
    expect(resolveRestoredRetry(row, [machine("remote", "0.1.14-rev.1", "boot-service")])).toBe(
      "current",
    );
  });
});

it("settles provider-only rows independently and keeps pending server work visible", () => {
  const row: UpdateRunMachine = {
    environmentId: EnvironmentId.make("fast"),
    label: "Fast",
    updatesProviders: true,
    server: null,
    handedOffVersion: null,
    startedAt: 0,
    result: null,
    failure: null,
    providerFailure: null,
  };
  expect(resolveUpdateRunMachineStatus(row, { status: "idle" })).toBe("providers");
  expect(finishMachineProviders(row, null)).toMatchObject({
    result: "done",
    updatesProviders: false,
  });
  const failure = machineProviderFailure([
    { status: "failed", line: "offline" },
    { status: "updated", driver: ProviderDriverKind.make("codex"), message: null },
    { status: "interrupted" },
  ]);
  expect(machineProviderFailure([{ status: "interrupted" }])).toBe("Provider update interrupted");
  expect(finishMachineProviders(row, failure)).toMatchObject({
    result: "failed",
    failure: "offline",
  });
  const server = {
    environmentId: row.environmentId,
    serverLabel: row.label,
    selfUpdate: "boot-service" as const,
    desktopAppUpdate: false,
    targetVersion: "0.1.12",
  };
  const pending = finishMachineProviders({ ...row, server }, failure);
  expect(resolveUpdateRunMachineStatus(pending, { status: "idle" })).toBe("waiting");
  expect(pending).toMatchObject({
    result: null,
    updatesProviders: false,
    providerFailure: "offline",
    server,
  });
});
