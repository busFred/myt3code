import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderEnvironmentSection, ProviderInstanceCard } from "./ProviderInstanceCard";
import { providerClients } from "./providerDriverMeta";
import {
  createProviderInstanceCopyDiff,
  type ProviderInstanceCopyShape,
} from "./providerInstanceCopy.logic";

const savedSecret = {
  name: "FAKE_API_KEY",
  value: "",
  sensitive: true,
  valueRedacted: true,
} as const;

describe("ProviderEnvironmentSection saved secrets", () => {
  it("requires a replacement before renaming or unlocking a stored secret", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[savedSecret]} onChange={onChange} />,
    );
    const name = screen.getByRole("textbox", { name: "Environment variable name 1" });
    const value = screen.getByLabelText("Environment variable value 1");
    const lock = screen.getByRole("button", {
      name: "Mark environment variable FAKE_API_KEY as sensitive",
    });

    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();
    await userEvent.fill(value, "unused-draft");
    await userEvent.clear(value);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();

    await userEvent.fill(value, "fake-replacement");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { ...savedSecret, value: "fake-replacement", valueRedacted: false },
    ]);
    await expect.element(name).toBeEnabled();
    await expect.element(lock).toBeEnabled();
    await userEvent.fill(name, "RENAMED_KEY");
    await userEvent.tab();
    await userEvent.click(
      screen.getByRole("button", { name: "Mark environment variable RENAMED_KEY as sensitive" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "RENAMED_KEY", value: "fake-replacement", sensitive: false, valueRedacted: false },
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove environment variable RENAMED_KEY" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("ProviderEnvironmentSection external settings writes", () => {
  it("does not duplicate a redacted published row on the sibling reseed", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[]} onChange={onChange} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Environment variable name 1" }),
      "STORE_ME",
    );
    await userEvent.fill(screen.getByLabelText("Environment variable value 1"), "fake-secret");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "STORE_ME", value: "fake-secret", sensitive: true, valueRedacted: false },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Environment variable name 2" }),
      "UNPUBLISHED_ONE",
    );

    // The stored secret comes back redacted, so the rows reseed without matching the echo.
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[{ name: "STORE_ME", value: "", sensitive: true, valueRedacted: true }]}
        onChange={onChange}
      />,
    );

    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 1" }))
      .toHaveValue("STORE_ME");
    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 2" }))
      .toHaveValue("UNPUBLISHED_ONE");
  });
});

describe("ProviderInstanceCard use on all machines", () => {
  const codex = ProviderDriverKind.make("codex");
  const shape: ProviderInstanceCopyShape = {
    secretConfigLabels: new Map(),
    dedicatedVariableNames: new Set(),
  };
  const laptop = (config: Record<string, unknown>) => ({
    environmentId: EnvironmentId.make("laptop"),
    label: "Laptop",
    instance: { driver: codex, config },
    locks: undefined,
  });
  function card(
    options: {
      readonly targets: ReadonlyArray<ReturnType<typeof laptop>>;
      readonly onCopy?: () => void;
    } & Partial<ComponentProps<typeof ProviderInstanceCard>>,
  ) {
    const { targets, onCopy = vi.fn(), ...overrides } = options;
    const instance = { driver: codex, config: { binaryPath: "/opt/codex" } };
    return (
      <ProviderInstanceCard
        instanceId={ProviderInstanceId.make("codex")}
        instance={instance}
        driverOption={providerClients.get(codex)}
        liveProvider={undefined}
        mode="editor"
        onUpdate={async () => true}
        hiddenModels={[]}
        favoriteModels={[]}
        modelOrder={[]}
        onHiddenModelsChange={() => {}}
        onCustomModelRemoved={() => {}}
        onToggleFavorite={() => {}}
        onModelOrderChange={() => {}}
        acrossMachines={{
          differs: createProviderInstanceCopyDiff(instance, { targets, shape, keyCopy: false }),
          onCopy,
          hazard: () => false,
        }}
        {...overrides}
      />
    );
  }

  it("offers a field only when another machine's value differs", async () => {
    const onCopy = vi.fn();
    await using screen = await render(
      card({ targets: [laptop({ binaryPath: "/usr/bin/codex" })], onCopy }),
    );
    const binary = screen.getByRole("button", { name: "Use Binary path on all machines" });
    await expect.element(binary).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use Launch arguments on all machines" }))
      .not.toBeInTheDocument();
    await userEvent.click(binary);
    expect(onCopy).toHaveBeenCalledWith("config:binaryPath");

    await screen.rerender(card({ targets: [laptop({ binaryPath: "/opt/codex" })], onCopy }));
    await expect.element(binary).not.toBeInTheDocument();
    await screen.rerender(card({ targets: [], onCopy }));
    await expect.element(binary).not.toBeInTheDocument();
  });

  it("stays hidden on a read-only device and without permission to write settings", async () => {
    const targets = [laptop({ binaryPath: "/usr/bin/codex" })];
    await using screen = await render(card({ targets, readOnly: true }));
    await expect
      .element(screen.getByRole("button", { name: "Use Binary path on all machines" }))
      .not.toBeInTheDocument();
    await screen.rerender(card({ targets, canWriteSettings: false }));
    await expect
      .element(screen.getByRole("button", { name: "Use Binary path on all machines" }))
      .not.toBeInTheDocument();
  });
});
