import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { managedInstanceLocks } from "../../state/managedPolicy";
import {
  createProviderInstanceCopyDiff,
  planProviderInstanceCopy,
  providerInstanceFieldDiffers,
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

describe("createProviderInstanceCopyDiff", () => {
  it("says whether any target differs per field, from one comparison each", () => {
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
    const differs = createProviderInstanceCopyDiff(source, {
      targets: [{ instance: same }, { instance: instance({ config: { binaryPath: "/other" } }) }],
      shape,
      keyCopy: false,
    });
    expect(differs("config:binaryPath")).toBe(true);
    expect(differs("displayName")).toBe(true);
    expect(differs("variables")).toBe(true);
    const aligned = createProviderInstanceCopyDiff(source, {
      targets: [{ instance: same }],
      shape,
      keyCopy: false,
    });
    // Variables have no order, and the unset usage access matches.
    expect(aligned("variables")).toBe(false);
    expect(aligned("usageAccess")).toBe(false);
    expect(aligned("config:binaryPath")).toBe(false);
    expect(createProviderInstanceCopyDiff(source, undefined)("displayName")).toBe(false);
  });
});

describe("planProviderInstanceCopy", () => {
  it("offers a field only where the values differ, treating empty as unset", () => {
    const source = instance({ config: { binaryPath: "/usr/bin/codex", homePath: "" } });
    expect(
      providerInstanceFieldDiffers(source, instance(), "config:binaryPath", shape, false),
    ).toBe(true);
    expect(
      providerInstanceFieldDiffers(
        source,
        instance({ config: { binaryPath: "/usr/bin/codex" } }),
        "config:binaryPath",
        shape,
        false,
      ),
    ).toBe(false);
    expect(providerInstanceFieldDiffers(source, instance(), "config:homePath", shape, false)).toBe(
      false,
    );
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
    expect(providerInstanceFieldDiffers(source, instance(), "config:apiKey", shape, false)).toBe(
      true,
    );
    const holding = instance({ config: { apiKey: "••••••" } });
    // Redacted values cannot be compared: a rotated key must stay pushable, but only when keys can go.
    expect(providerInstanceFieldDiffers(source, holding, "config:apiKey", shape, true)).toBe(true);
    expect(providerInstanceFieldDiffers(source, holding, "config:apiKey", shape, false)).toBe(
      false,
    );
  });

  it("never erases a key stored on the target because the source value is empty", () => {
    const target = instance({ config: { apiKey: "••••••" }, environment: [stored("CODEX_HOME")] });
    const emptyConfig = instance({ config: { apiKey: "" } });
    const config = planProviderInstanceCopy(emptyConfig, target, "config:apiKey", shape);
    expect(config.instance).toBe(target);
    expect(config.changed).toBe(false);
    expect(providerInstanceFieldDiffers(emptyConfig, target, "config:apiKey", shape, true)).toBe(
      false,
    );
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
