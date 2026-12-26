import { managedInstanceLocks } from "@t3tools/client-runtime/provider-instance-settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  createProviderInstanceMixed,
  planProviderInstanceCopy,
  providerInstanceChangedFields,
  providerInstanceFieldLocked,
  resolveProviderInstanceCopyTargets,
  type ProviderInstanceCopyEnvironment,
  type ProviderInstanceCopyShape,
} from "./providerInstanceCopy.logic";

const codex = ProviderDriverKind.make("codex");
const shape: ProviderInstanceCopyShape = {
  secretConfigLabels: new Map([["apiKey", "API key"]]),
  dedicatedVariableNames: new Set(["CODEX_HOME"]),
};
const instance = (patch: Partial<ProviderInstanceConfig> = {}): ProviderInstanceConfig => ({
  driver: codex,
  ...patch,
});
const stored = (name: string): ProviderInstanceEnvironmentVariable => ({
  name,
  value: "",
  sensitive: true,
  valueRedacted: true,
});
const plain = (name: string, value: string): ProviderInstanceEnvironmentVariable => ({
  name,
  value,
  sensitive: false,
});

const mixed = (
  shown: ProviderInstanceConfig,
  other: ProviderInstanceConfig,
  field: Parameters<ReturnType<typeof createProviderInstanceMixed>>[0],
) => createProviderInstanceMixed(shown, [{ instance: other }], shape)(field);

describe("createProviderInstanceMixed", () => {
  it("says whether any machine differs per field, from one comparison each", () => {
    const source = instance({
      displayName: "Work",
      config: { binaryPath: "/usr/bin/codex" },
      environment: [plain("B", "2"), plain("A", "1")],
    });
    const same = instance({
      displayName: "Work",
      config: { binaryPath: "/usr/bin/codex" },
      environment: [plain("A", "1"), plain("B", "2")],
    });
    const across = createProviderInstanceMixed(
      source,
      [{ instance: same }, { instance: instance({ config: { binaryPath: "/other" } }) }],
      shape,
    );
    expect(across("config:binaryPath")).toBe(true);
    expect(across("displayName")).toBe(true);
    expect(across("variables")).toBe(true);
    const aligned = createProviderInstanceMixed(source, [{ instance: same }], shape);
    // Variables have no order, and the unset usage access matches.
    expect(aligned("variables")).toBe(false);
    expect(aligned("usageAccess")).toBe(false);
    expect(aligned("config:binaryPath")).toBe(false);
  });

  it("compares keys by presence, both ways, and on or off by its effect", () => {
    const holding = instance({ config: { apiKey: "••••••" } });
    expect(mixed(holding, instance(), "config:apiKey")).toBe(true);
    expect(mixed(instance(), holding, "config:apiKey")).toBe(true);
    // Redacted values cannot be compared, so two stored keys read as the same.
    expect(mixed(holding, instance({ config: { apiKey: "••••" } }), "config:apiKey")).toBe(false);
    expect(mixed(instance(), instance({ enabled: true }), "enabled")).toBe(false);
    expect(mixed(instance(), instance({ enabled: false }), "enabled")).toBe(true);
  });
});

describe("providerInstanceChangedFields", () => {
  it("finds the edited fields and carries a key the user typed or cleared", () => {
    const shown = instance({
      config: { apiKey: "••••••", binaryPath: "/a" },
      environment: [stored("TOKEN")],
    });
    const typed = providerInstanceChangedFields(
      shown,
      instance({ ...shown, config: { apiKey: "sk-new", binaryPath: "/a" } }),
      shape,
    );
    expect(typed.fields).toEqual(["config:apiKey"]);
    expect(
      planProviderInstanceCopy(
        instance({ config: { apiKey: "sk-new" } }),
        instance(),
        "config:apiKey",
        shape,
        typed.edited,
      ).instance,
    ).toEqual(instance({ config: { apiKey: "sk-new" } }));

    const cleared = providerInstanceChangedFields(
      shown,
      instance({ config: { apiKey: "", binaryPath: "/a" }, environment: [] }),
      shape,
    );
    expect(cleared.fields).toEqual(["variables", "config:apiKey"]);
    expect(
      planProviderInstanceCopy(
        instance({ config: { apiKey: "" } }),
        instance({ config: { apiKey: "••" }, environment: [stored("TOKEN")] }),
        "variables",
        shape,
        cleared.edited,
      ).instance.environment,
    ).toBeUndefined();
    // Keys the edit did not touch stay as each machine stores them.
    expect(
      providerInstanceChangedFields(shown, instance({ ...shown, displayName: "Work" }), shape),
    ).toEqual({ fields: ["displayName"], edited: new Set() });
  });

  it("turns a provider on or off, with a config flag that would override it", () => {
    const plan = planProviderInstanceCopy(
      instance({ enabled: true }),
      instance({ config: { enabled: false, binaryPath: "/b" } }),
      "enabled",
      shape,
    );
    expect(plan.changed).toBe(true);
    expect(plan.instance).toEqual(
      instance({ enabled: true, config: { enabled: true, binaryPath: "/b" } }),
    );
  });
});

describe("planProviderInstanceCopy", () => {
  it("counts a field as mixed only where the values differ, treating empty as unset", () => {
    const source = instance({ config: { binaryPath: "/usr/bin/codex", homePath: "" } });
    expect(mixed(source, instance(), "config:binaryPath")).toBe(true);
    expect(
      mixed(source, instance({ config: { binaryPath: "/usr/bin/codex" } }), "config:binaryPath"),
    ).toBe(false);
    expect(mixed(source, instance(), "config:homePath")).toBe(false);
  });

  it("copies one config key and clears it when the source has none", () => {
    const target = instance({ config: { binaryPath: "/old", homePath: "/home" } });
    expect(
      planProviderInstanceCopy(
        instance({ config: { binaryPath: "/new" } }),
        target,
        "config:binaryPath",
        shape,
      ).instance,
    ).toEqual(instance({ config: { binaryPath: "/new", homePath: "/home" } }));
    expect(
      planProviderInstanceCopy(instance(), target, "config:binaryPath", shape).instance,
    ).toEqual(instance({ config: { homePath: "/home" } }));
  });

  it("copies the display name with its color", () => {
    const plan = planProviderInstanceCopy(
      instance({ displayName: "Work", accentColor: "#112233" }),
      instance({ displayName: "Home" }),
      "displayName",
      shape,
    );
    expect(plan.instance).toEqual(instance({ displayName: "Work", accentColor: "#112233" }));
  });

  it("copies plain variables and references, and keeps secrets stored on the target", () => {
    const reference = {
      name: "KEY_FROM_VAULT",
      value: { provider: "onepassword" as never, reference: "op://vault/item" },
      sensitive: true,
    };
    const plan = planProviderInstanceCopy(
      instance({
        environment: [plain("BASE_URL", "https://a"), reference, stored("API_KEY")],
      }),
      instance({
        environment: [
          plain("CODEX_HOME", "/target-home"),
          plain("ONLY_HERE", "1"),
          stored("TARGET_SECRET"),
        ],
      }),
      "variables",
      shape,
    );
    expect(plan.instance.environment).toEqual([
      plain("CODEX_HOME", "/target-home"),
      plain("BASE_URL", "https://a"),
      reference,
      stored("TARGET_SECRET"),
    ]);
    expect(plan.storedSecrets).toEqual([{ kind: "environment", name: "API_KEY" }]);
  });

  it("skips a stored secret in a row of its own and in a config field", () => {
    const source = instance({
      config: { apiKey: "••••••" },
      environment: [stored("CODEX_HOME")],
    });
    const config = planProviderInstanceCopy(source, instance(), "config:apiKey", shape);
    expect(config.instance).toEqual(instance());
    expect(config.storedSecrets).toEqual([{ kind: "config", name: "apiKey" }]);
    const variable = planProviderInstanceCopy(source, instance(), "environment:CODEX_HOME", shape);
    expect(variable.changed).toBe(false);
    expect(variable.storedSecrets).toEqual([{ kind: "environment", name: "CODEX_HOME" }]);
  });

  it("never erases a key stored on the target because the source value is empty", () => {
    const target = instance({ config: { apiKey: "••••••" }, environment: [stored("CODEX_HOME")] });
    const emptyConfig = instance({ config: { apiKey: "" } });
    const config = planProviderInstanceCopy(emptyConfig, target, "config:apiKey", shape);
    expect(config.instance).toBe(target);
    expect(config.changed).toBe(false);
    const emptyVariable = instance({
      environment: [{ name: "CODEX_HOME", value: "", sensitive: true }],
    });
    expect(
      planProviderInstanceCopy(emptyVariable, target, "environment:CODEX_HOME", shape).instance,
    ).toBe(target);
    const generic = instance({ environment: [stored("TOKEN")] });
    expect(
      planProviderInstanceCopy(
        instance({ environment: [{ name: "TOKEN", value: "", sensitive: true }] }),
        generic,
        "variables",
        shape,
      ).instance.environment,
    ).toEqual(generic.environment);
  });

  it("does not count an empty sensitive variable as a stored key", () => {
    const source = instance({ environment: [{ name: "TOKEN", value: "", sensitive: true }] });
    expect(planProviderInstanceCopy(source, instance(), "variables", shape).storedSecrets).toEqual(
      [],
    );
  });

  it("reads the last variable of a name, as the server does", () => {
    const source = instance({ environment: [plain("CODEX_HOME", "/first"), stored("CODEX_HOME")] });
    expect(
      planProviderInstanceCopy(source, instance(), "environment:CODEX_HOME", shape).storedSecrets,
    ).toEqual([{ kind: "environment", name: "CODEX_HOME" }]);
  });

  it("does not erase a secret stored on the target when the source has none", () => {
    expect(
      planProviderInstanceCopy(
        instance(),
        instance({ config: { apiKey: "••••••" }, environment: [stored("CODEX_HOME")] }),
        "config:apiKey",
        shape,
      ).changed,
    ).toBe(false);
    expect(
      planProviderInstanceCopy(
        instance(),
        instance({ environment: [stored("CODEX_HOME")] }),
        "environment:CODEX_HOME",
        shape,
      ).changed,
    ).toBe(false);
  });
});

describe("providerInstanceFieldLocked", () => {
  const policy = {
    organization: "Acme",
    limits: {
      providers: {
        lockedInstanceFields: { [codex]: ["config.binaryPath", "environment.BASE_URL"] },
      },
    },
  };
  const locks = managedInstanceLocks(policy as never, codex);

  it("blocks only what the target's policy pins", () => {
    const source = instance({ environment: [plain("BASE_URL", "x")] });
    expect(providerInstanceFieldLocked(locks, source, instance(), "config:binaryPath", shape)).toBe(
      true,
    );
    expect(providerInstanceFieldLocked(locks, source, instance(), "config:homePath", shape)).toBe(
      false,
    );
    expect(providerInstanceFieldLocked(locks, source, instance(), "variables", shape)).toBe(true);
    expect(providerInstanceFieldLocked(undefined, source, instance(), "variables", shape)).toBe(
      false,
    );
  });
});

describe("resolveProviderInstanceCopyTargets", () => {
  const instanceId = ProviderInstanceId.make("codex_work");
  const id = (value: string) => EnvironmentId.make(value);
  const environment = (
    name: string,
    options: {
      readonly providerInstances?: Record<string, ProviderInstanceConfig>;
      readonly phase?: "connected" | "connecting";
    } = {},
  ) =>
    ({
      environmentId: id(name),
      label: name,
      connection: { phase: options.phase ?? "connected" },
      serverConfig: { settings: { providerInstances: options.providerInstances ?? {} } },
    }) as unknown as ProviderInstanceCopyEnvironment;

  it("targets the same instance and driver on connected machines, and names the rest", () => {
    const { targets, lacking } = resolveProviderInstanceCopyTargets(
      [
        environment("source", { providerInstances: { [instanceId]: instance() } }),
        environment("has-it", {
          providerInstances: { [instanceId]: instance({ displayName: "Work" }) },
        }),
        environment("other-driver", {
          providerInstances: { [instanceId]: { driver: ProviderDriverKind.make("claudeAgent") } },
        }),
        environment("live-only"),
        environment("without"),
        environment("offline", { phase: "connecting" }),
      ],
      { environmentId: id("source"), instanceId, driver: codex },
      (environmentId) => environmentId === id("live-only"),
    );
    expect(targets.map((target) => [target.label, target.instance])).toEqual([
      ["has-it", instance({ displayName: "Work" })],
      ["live-only", instance()],
    ]);
    expect(lacking).toEqual(["other-driver", "without"]);
  });
});
