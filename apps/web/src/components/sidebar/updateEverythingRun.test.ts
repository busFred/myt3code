import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig, ServerSelfUpdateOutcome } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import type { MachineAppUpdateResult } from "@t3tools/client-runtime/state/machineAppUpdate";
import * as Effect from "effect/Effect";
import { toastManager } from "../ui/toast";
import type { ServerUpdateOutcome, ServerUpdateTarget } from "../ServerUpdateAction";
import type {
  UpdateEverythingRun,
  RestoredRetry,
  UpdateRunMachine,
} from "./updateEverything.logic";
import {
  retryFailedUpdateRunServers,
  setUpdateEverythingRun,
  startDesktopUpdateLaunchNotice,
} from "./updateEverythingRun";

function relaunchWhileRestarting(environmentId: EnvironmentId, updateId?: string) {
  const now = 1_800_000_000_000;
  vi.useFakeTimers({ now });
  const store = new Map([
    [
      "t3code:update-everything-result:v1",
      JSON.stringify({
        savedAt: now,
        localVersion: null,
        updatedServers: 0,
        updatedProviders: 0,
        failures: [],
        handedOff: [
          {
            environmentId,
            label: "Slow",
            targetVersion: "9.9.9",
            startedAt: now,
            ...(updateId === undefined ? {} : { updateId }),
          },
        ],
      }),
    ],
  ]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
    },
  });
  return startDesktopUpdateLaunchNotice();
}

describe("startDesktopUpdateLaunchNotice", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a server that is still restarting from looking idle after the app relaunches", async () => {
    const environmentId = EnvironmentId.make("slow-machine");
    const stop = relaunchWhileRestarting(environmentId);
    try {
      // Lets the registry run its cleanup of unobserved atoms before the UI mounts.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(appAtomRegistry.get(serverEnvironment.updateStateAtom(environmentId))).toMatchObject({
        status: "running",
        stage: "resuming",
        targetVersion: "9.9.9",
      });
    } finally {
      await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
      stop();
    }
  });

  it("clears the restored state when the server never comes back", async () => {
    const environmentId = EnvironmentId.make("lost-machine");
    const stateAtom = serverEnvironment.updateStateAtom(environmentId);
    const stop = relaunchWhileRestarting(environmentId);
    // Observed like the UI does, so the registry cannot reset it by dropping the atom.
    const release = appAtomRegistry.mount(stateAtom);
    try {
      await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
      expect(appAtomRegistry.get(stateAtom)).toEqual({ status: "idle" });
    } finally {
      release();
      stop();
    }
  });

  it("reports this update's rollback instead of restarting until the timeout", async () => {
    const environmentId = EnvironmentId.make("rolled-back-machine");
    const stateAtom = serverEnvironment.updateStateAtom(environmentId);
    const outcomeAtom = Atom.make<AsyncResult.AsyncResult<ServerSelfUpdateOutcome>>(
      AsyncResult.initial(),
    );
    using _outcome = vi.spyOn(serverEnvironment, "updateOutcome").mockReturnValue(outcomeAtom);
    using addToast = vi.spyOn(toastManager, "add");
    const stop = relaunchWhileRestarting(environmentId, "update-2");
    const release = appAtomRegistry.mount(stateAtom);
    const outcome = (id: string, reason: string) =>
      AsyncResult.success<ServerSelfUpdateOutcome>({
        id,
        fromVersion: "9.9.8",
        targetVersion: "9.9.9",
        status: "rolled-back",
        reason,
      });
    try {
      expect(appAtomRegistry.get(stateAtom)).toMatchObject({
        status: "running",
        updateId: "update-2",
      });
      appAtomRegistry.set(outcomeAtom, outcome("update-1", "an earlier attempt"));
      expect(appAtomRegistry.get(stateAtom)).toMatchObject({ status: "running" });

      appAtomRegistry.set(outcomeAtom, outcome("update-2", "candidate-exited:1"));
      expect(appAtomRegistry.get(stateAtom)).toEqual({ status: "idle" });
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          description: expect.objectContaining({
            props: expect.objectContaining({ children: "Slow: candidate-exited:1" }),
          }),
        }),
      );
    } finally {
      release();
      stop();
    }
  });
});

describe("retryFailedUpdateRunServers", () => {
  it("settles a failed server that already restarted on the target and retries only the others", () => {
    const targetVersion = "9.9.9";
    const serverVersions = new Map([
      [EnvironmentId.make("already-updated"), targetVersion],
      [EnvironmentId.make("behind"), "9.9.8"],
    ]);
    using _config = vi
      .spyOn(serverEnvironment, "configValueAtom")
      .mockImplementation((environmentId) =>
        Atom.make({
          environment: { serverVersion: serverVersions.get(environmentId!) },
        } as unknown as ServerConfig),
      );
    const rejection = "Remote updates must select a newer server version.";
    const failedMachine = (environmentId: EnvironmentId) => ({
      environmentId,
      label: environmentId,
      updatesProviders: false,
      server: {
        environmentId,
        serverLabel: environmentId,
        selfUpdate: "boot-service" as const,
        targetVersion,
      },
      handedOffVersion: null,
      startedAt: 0,
      result: "failed" as const,
      failure: rejection,
      providerFailure: null,
    });
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [...serverVersions.keys()].map(failedMachine),
    }));
    const update = vi.fn(
      (_target: ServerUpdateTarget) => new Promise<ServerUpdateOutcome>(() => {}),
    );

    retryFailedUpdateRunServers(update);

    let run: UpdateEverythingRun | null = null;
    setUpdateEverythingRun((current) => {
      run = current;
      return null;
    });
    expect(update.mock.calls.map(([target]) => target.environmentId)).toEqual(["behind"]);
    expect(
      (run as UpdateEverythingRun | null)?.machines.map(({ environmentId, result, server }) => ({
        environmentId,
        result,
        retryable: server !== null,
      })),
    ).toEqual([
      { environmentId: "already-updated", result: "done", retryable: false },
      { environmentId: "behind", result: null, retryable: true },
    ]);
  });
});

describe("desktop apps of other machines", () => {
  const environmentId = EnvironmentId.make("machine-with-app");
  const targetVersion = "9.9.9";
  const runsTarget = () =>
    vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(
      Atom.make({
        environment: { serverVersion: targetVersion, capabilities: { machineAppUpdate: true } },
      } as unknown as ServerConfig),
    );
  const answers = (result: MachineAppUpdateResult) =>
    vi.spyOn(serverEnvironment.updateMachineApp, "run").mockReturnValue(Effect.succeed(result));
  const failedApp: UpdateRunMachine = {
    environmentId,
    label: "Laptop",
    updatesProviders: false,
    server: null,
    handedOffVersion: null,
    startedAt: 0,
    result: "failed",
    failure: "Server updated, app not: Settings there has unsaved changes.",
    providerFailure: null,
    app: { version: targetVersion, state: "failed" },
  };
  const readRun = () => {
    let run: UpdateEverythingRun | null = null;
    setUpdateEverythingRun((current) => (run = current));
    return run as UpdateEverythingRun | null;
  };

  afterEach(() => {
    setUpdateEverythingRun(() => null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries only the app when its server is updated already", async () => {
    using _config = runsTarget();
    using ask = answers({ status: "failed", reason: "Settings there has unsaved changes." });
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [failedApp],
    }));
    const updateServer = vi.fn();
    retryFailedUpdateRunServers(updateServer);
    await vi.waitFor(() => expect(readRun()?.machines[0]?.result).toBe("failed"));
    expect(updateServer).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledOnce();
    expect(readRun()?.machines[0]).toMatchObject({
      failure: "App not updated: Settings there has unsaved changes.",
      app: { state: "failed" },
    });

    ask.mockReturnValue(Effect.succeed({ status: "updated" }));
    retryFailedUpdateRunServers(updateServer);
    // Everything is done, so the run closes.
    await vi.waitFor(() => expect(readRun()).toBeNull());
  });

  it("goes on with an app after this one restarted, and says what is left to do", async () => {
    const now = 1_800_000_000_000;
    vi.useFakeTimers({ now, toFake: ["Date"] });
    using _config = runsTarget();
    using ask = answers({ status: "updated", note: "quit and reopen T3 Code there" });
    using addToast = vi.spyOn(toastManager, "add");
    const store = new Map([
      [
        "t3code:update-everything-result:v1",
        JSON.stringify({
          savedAt: now,
          localVersion: null,
          updatedServers: 0,
          updatedProviders: 0,
          failures: [],
          handedOff: [{ environmentId, label: "Laptop", targetVersion, startedAt: now, app: true }],
        }),
      ],
    ]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        removeItem: (key: string) => store.delete(key),
      },
    });
    const stop = startDesktopUpdateLaunchNotice();
    try {
      await vi.waitFor(() =>
        expect(addToast).toHaveBeenLastCalledWith(
          expect.objectContaining({
            title: "Updated 1 server, plus the app on 1 machine",
            description: expect.objectContaining({
              props: expect.objectContaining({
                children: "Laptop: App updated: quit and reopen T3 Code there.",
              }),
            }),
          }),
        ),
      );
      expect(ask).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it.each([
    { name: "came back late", version: targetVersion, updates: 0 },
    { name: "is still behind", version: "9.9.8", updates: 1 },
  ])(
    "retries the app too when the server of a restored run $name",
    async ({ version, updates }) => {
      const now = 1_800_000_000_000;
      vi.useFakeTimers({ now });
      const config = Atom.make<ServerConfig | null>(null).pipe(Atom.keepAlive);
      using _config = vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(config);
      using ask = answers({ status: "updated" });
      using _toast = vi.spyOn(toastManager, "add");
      const store = new Map([
        [
          "t3code:update-everything-result:v1",
          JSON.stringify({
            savedAt: now,
            localVersion: null,
            updatedServers: 0,
            updatedProviders: 0,
            failures: [],
            handedOff: [
              { environmentId, label: "Laptop", targetVersion, startedAt: now, app: true },
            ],
          }),
        ],
      ]);
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          removeItem: (key: string) => store.delete(key),
        },
      });
      const stop = startDesktopUpdateLaunchNotice();
      const run = (serverVersion: string) =>
        appAtomRegistry.set(config, {
          environment: { serverVersion, capabilities: { machineAppUpdate: true } },
        } as unknown as ServerConfig);
      try {
        await vi.advanceTimersByTimeAsync(33 * 60_000);
        expect(readRun()?.machines[0]).toMatchObject({
          result: "failed",
          app: { version: targetVersion, state: "wanted" },
        });
        expect(ask).not.toHaveBeenCalled();

        run(version);
        const updateServer = vi.fn(async (): Promise<ServerUpdateOutcome> => {
          run(targetVersion);
          return { status: "updated" };
        });
        const target: RestoredRetry =
          updates === 0
            ? "current"
            : { environmentId, serverLabel: "Laptop", selfUpdate: "boot-service", targetVersion };
        retryFailedUpdateRunServers(updateServer, new Map([[environmentId, target]]));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(updateServer).toHaveBeenCalledTimes(updates);
        expect(ask).toHaveBeenCalledOnce();
        expect(readRun()).toBeNull();
      } finally {
        stop();
      }
    },
  );
});
