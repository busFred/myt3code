import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  toggleFavorite: vi.fn(),
  mutateProviderInstance: vi.fn(),
  mutateOtherInstance: vi.fn(),
  otherEnvironments: [] as ReadonlyArray<unknown>,
  otherProviders: new Map<string, ReadonlyArray<unknown>>(),
  writableOthers: new Set<string>(),
  confirm: vi.fn<() => Promise<boolean>>(),
  scope: null as unknown,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make(null);
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
    mutateProviderInstance: "mutate-other-instance",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
      "mutate-other-instance": state.mutateOtherInstance,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === state.providerAuthQuery ? state.providerAuth : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((environmentId: string) => {
    state.readEnvironmentIds.push(environmentId);
    return state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  useUpdateEnvironmentModelPreferences: (() => state.updateModelPreferences) as never,
  useToggleEnvironmentModelFavorite: (() => state.toggleFavorite) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device"
      ? requested === "providers:manage"
        ? state.canManageProviders
        : requested === "settings:write"
          ? state.canWriteSettings
          : requested === "orchestration:read"
      : requested === "providers:manage" && state.writableOthers.has(environmentId);
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: state.otherEnvironments })) as never,
  useEnvironmentIdsWithProvider: (() => new Set()) as never,
  useLiveProviderInstanceKeys: (() => new Set()) as never,
  readEnvironments: (() => state.otherEnvironments) as never,
  readEnvironmentProviders: ((environmentId: string) =>
    state.otherProviders.get(environmentId)) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    control,
    acrossMachines,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    acrossMachines?: { label: string; onCopy: () => void };
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {acrossMachines ? (
        <button type="button" onClick={acrossMachines.onCopy}>
          Use {acrossMachines.label} on all machines
        </button>
      ) : null}
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useOptionalSettingsScope: (() => state.scope) as never,
}));
vi.mock(import("./useRenderedSettingsPathname"), async (original) => ({
  ...(await original()),
  useRenderedSettingsPathname: () => "/settings/providers",
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { providerManualRefreshStampAtom } from "../../state/server";
import { toastManager } from "../ui/toast";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";
import { SettingsScopeSentence } from "./SettingsScopeSentence";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly targetInstanceId?: ProviderInstanceId;
  readonly allMachines?: boolean;
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          allMachines={options?.allMachines === true}
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          {...(options?.targetInstanceId === undefined
            ? {}
            : { targetInstanceId: options.targetInstanceId })}
        />
      </div>
    </RegistryContext.Provider>
  );
}

// The section header and the end of the provider list both offer Add provider.

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.providerAuth = null;
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset();
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  // The server answers with what it saved: everything that was sent.
  state.mutateOtherInstance
    .mockReset()
    .mockImplementation(
      async ({
        input,
      }: {
        input: { providerInstanceMutation: { instanceId: string; instance: unknown } };
      }) =>
        AsyncResult.success({
          providerInstances: {
            [input.providerInstanceMutation.instanceId]: input.providerInstanceMutation.instance,
          },
        }),
    );
  state.scope = null;
  state.otherEnvironments = [];
  state.otherProviders = new Map();
  state.writableOthers = new Set();
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  await setProviders([]);
}

describe("EnvironmentProviderSettings routing", () => {
  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByText("This provider instance is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("switch", { name: "Enable Work" }).first());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });

  it("lists an ACP instance once when its id is a built-in driver's default id", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: "Antigravity",
          config: { source: "local", commandPath: "/path/to/acp-agent", commandArgs: ["acp"] },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "Antigravity",
      },
    ]);
    await using _screen = await render(panel());
    await expect
      .element(page.getByRole("switch", { name: "Enable Antigravity" }).first())
      .toBeVisible();

    expect(page.getByRole("switch", { name: "Enable Antigravity" }).elements()).toHaveLength(1);
  });

  it("lets a signed-out managed Codex account switch to the existing CLI", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
    };
    state.providerAuth = {
      instanceId: codexId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [{ id: "chatgpt-profile:work", name: "Work", description: null, type: "agent" }],
    };
    await setProviders([
      {
        ...provider(),
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByRole("button", { name: "Reconnect account" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use existing CLI" }).element());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: codexId,
        instance: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
      {},
    );
  });
});

describe("EnvironmentProviderSettings on all machines", () => {
  const codex = ProviderDriverKind.make("codex");
  const machine = (label: string, providerInstances: Record<string, unknown> = {}) => ({
    environmentId: EnvironmentId.make(label),
    label,
    displayUrl: null,
    connection: { phase: "connected" },
    serverConfig: { settings: { providerInstances } },
  });
  // The page reads this machine through its own settings hook, and every machine from the list.
  const thisMachine = (providerInstances: Record<string, unknown>) => {
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, providerInstances } as UnifiedSettings;
    return { ...machine("remote-device", providerInstances), label: "Remote device" };
  };
  const sent = () =>
    state.mutateOtherInstance.mock.calls.map(([request]) => {
      const { environmentId: id, input } = request as {
        environmentId: string;
        input: { providerInstanceMutation: { instance: unknown } };
      };
      return [id, input.providerInstanceMutation.instance];
    });

  it("shows a value the machines share, and Mixed where they differ", async () => {
    await setup();
    const shared = { binaryPath: "/opt/codex" };
    state.otherEnvironments = [
      thisMachine({ [codexId]: { driver: codex, config: { ...shared, homePath: "/a" } } }),
      machine("laptop", {
        [codexId]: { driver: codex, enabled: false, config: { ...shared, homePath: "/b" } },
      }),
    ];
    await using _screen = await render(panel({ allMachines: true, targetInstanceId: codexId }));

    await expect.element(page.getByLabelText("Binary path")).toHaveValue("/opt/codex");
    const home = page.getByLabelText("CODEX_HOME path");
    await expect.element(home).toHaveValue("");
    await expect.element(home).toHaveAttribute("placeholder", "Mixed");
    await expect
      .element(page.getByRole("switch", { name: "Enable Codex" }))
      .toHaveAttribute("aria-checked", "mixed");
    // Signing in and updating stay per machine, and so do the settings below the list.
    await expect
      .element(page.getByRole("button", { name: /on all machines/ }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Advanced")).not.toBeInTheDocument();
  });

  it("saves an edit on every machine with the instance and names the rest", async () => {
    await setup();
    state.otherEnvironments = [
      thisMachine({ [codexId]: { driver: codex, config: { binaryPath: "/opt/codex" } } }),
      machine("laptop", { [codexId]: { driver: codex, config: { homePath: "/h" } } }),
      machine("tablet"),
      machine("desk", { [codexId]: { driver: codex } }),
    ];
    state.writableOthers = new Set(["laptop"]);
    using toast = vi.spyOn(toastManager, "add");
    await using _screen = await render(panel({ allMachines: true, targetInstanceId: codexId }));
    await userEvent.fill(page.getByLabelText("Binary path"), "/usr/bin/codex");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect(sent()).toEqual([
      ["remote-device", { driver: codex, config: { binaryPath: "/usr/bin/codex" } }],
      ["laptop", { driver: codex, config: { homePath: "/h", binaryPath: "/usr/bin/codex" } }],
    ]);
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    const { description } = toast.mock.calls[0]![0] as { description: string };
    expect(description).toContain("lacks permission to change settings on desk");
    expect(description).toContain("Skipped tablet");
  });

  it("writes a value that matches this machine to the machines that differ", async () => {
    await setup();
    state.otherEnvironments = [
      thisMachine({ [codexId]: { driver: codex, config: { homePath: "/a" } } }),
      machine("laptop", { [codexId]: { driver: codex, config: { homePath: "/b" } } }),
    ];
    state.writableOthers = new Set(["laptop"]);
    await using _screen = await render(panel({ allMachines: true, targetInstanceId: codexId }));
    await userEvent.fill(page.getByLabelText("CODEX_HOME path"), "/a");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() =>
      expect(sent()).toEqual([["laptop", { driver: codex, config: { homePath: "/a" } }]]),
    );
  });

  it("enters a new key on every machine", async () => {
    await setup();
    const cursor = ProviderDriverKind.make("cursor");
    const cursorId = ProviderInstanceId.make("cursor_work");
    const stored = { name: "CURSOR_API_KEY", value: "", sensitive: true, valueRedacted: true };
    state.otherEnvironments = [
      thisMachine({ [cursorId]: { driver: cursor, environment: [stored] } }),
      machine("laptop", { [cursorId]: { driver: cursor } }),
    ];
    state.writableOthers = new Set(["laptop"]);
    await using _screen = await render(panel({ allMachines: true, targetInstanceId: cursorId }));
    const key = page.getByLabelText("Grok Build API key");
    await expect.element(key).toHaveAttribute("placeholder", "Mixed");
    await userEvent.fill(key, "sk-new");
    await userEvent.keyboard("{Enter}");

    const typed = { name: "CURSOR_API_KEY", value: "sk-new", sensitive: true };
    await vi.waitFor(() =>
      expect(sent()).toEqual([
        ["remote-device", { driver: cursor, environment: [typed] }],
        ["laptop", { driver: cursor, environment: [typed] }],
      ]),
    );
  });

  it("leaves one machine's page as it was, with no per-field copy", async () => {
    await setup();
    state.otherEnvironments = [
      machine("laptop", { [codexId]: { driver: codex, config: { binaryPath: "/other" } } }),
    ];
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [codexId]: { driver: codex, config: { binaryPath: "/opt/codex" } } },
    };
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByLabelText("Binary path")).toHaveValue("/opt/codex");
    await expect
      .element(page.getByRole("button", { name: /on all machines/ }))
      .not.toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Binary path"), "/usr/bin/codex");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledOnce());
    expect(state.mutateOtherInstance).not.toHaveBeenCalled();
  });
});

describe("SettingsScopeSentence on the Providers page", () => {
  const machine = (label: string) => ({
    environmentId: EnvironmentId.make(label),
    label,
    displayUrl: null,
    connection: { phase: "connected" },
    serverConfig: null,
  });

  it("offers All machines, selects it, and says what it does", async () => {
    await setup();
    state.otherEnvironments = [machine("desk"), machine("laptop")];
    state.scope = {
      search: { machine: "desk" },
      scope: { kind: "environment" },
      groups: [],
      singleEnvironment: true,
      selectScope: vi.fn(),
    };
    await using screen = await render(<SettingsScopeSentence />, {
      router: "/settings/providers",
    });
    await userEvent.click(page.getByRole("button", { name: "Environment scope: desk" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "All machines" }));

    await vi.waitFor(() =>
      expect(screen.router?.state.location.search).toMatchObject({ allMachines: true }),
    );
    await expect
      .element(page.getByRole("button", { name: "Environment scope: All machines" }))
      .toBeVisible();
    await expect
      .element(page.getByText("Changes here are saved on every machine that has the provider."))
      .toBeVisible();
  });
});

describe("EnvironmentProviderSettings instance removal", () => {
  it("offers delete for an ACP instance whose id is a built-in driver's default id", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: "Antigravity",
          config: { source: "local", commandPath: "/path/to/acp-agent", commandArgs: ["acp"] },
        },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: instanceId }));

    await expect
      .element(page.getByRole("button", { name: `Delete instance ${instanceId}` }))
      .toBeVisible();
  });

  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    const remove = page.getByRole("button", { name: `Delete instance ${customId}` });
    await userEvent.click(remove);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
  });
  it("lets a provider manager without settings access turn on automatic CLI updates", async () => {
    await setup();
    state.canWriteSettings = false;
    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("switch", { name: "Automatically update provider CLIs" }));

    expect(state.updateSettings).toHaveBeenCalledWith({ autoUpdateProviders: true });
  });

  it("records the latest server checkedAt on refresh completion after a concurrent provider push", async () => {
    await setup();
    const initial = provider();
    await setProviders([initial]);
    let resolveRefresh!: (value: AsyncResult.AsyncResult<undefined>) => void;
    state.refresh.mockImplementationOnce(
      () =>
        new Promise<AsyncResult.AsyncResult<undefined>>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: /Refresh provider status/ }));
    expect(state.refresh).toHaveBeenCalledTimes(1);

    // A concurrent provider push advances checkedAt before the refresh RPC resolves.
    const concurrentCheckedAt = "2026-07-24T12:01:00.000Z";
    await setProviders([{ ...initial, checkedAt: concurrentCheckedAt }]);

    await act(async () => {
      resolveRefresh(AsyncResult.success(undefined));
    });

    await expect
      .poll(
        () => appAtomRegistry.get(providerManualRefreshStampAtom(environmentId))?.serverCheckedAt,
      )
      .toBe(concurrentCheckedAt);
  });
});
