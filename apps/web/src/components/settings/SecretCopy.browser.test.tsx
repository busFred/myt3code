import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SecretCopyDialogHost } from "./SecretCopyDialogHost";
import { secretCopySlot, type SecretCopyItem } from "./secretCopy.logic";
import { UseOnAllMachinesButton } from "./settingsLayout";
import { copySavedSecrets, useSecretCopyCandidates } from "./settingsSecretCopy";

const source = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({
  run: vi.fn(),
  toast: vi.fn(),
  closeToast: vi.fn(),
  permitted: null as unknown as Atom.Writable<boolean>,
  routeOffered: true,
  machines: ["desktop", "server"],
  answers: new Map<string, unknown>(),
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: state.run as never,
}));
vi.mock(import("../../state/peerLinks"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    peerLinkEnvironment: {
      ...actual.peerLinkEnvironment,
      copySecret: {
        ...actual.peerLinkEnvironment.copySecret,
        permissionAtom: () => state.permitted,
      },
    },
  } as never;
});
vi.mock(import("../../state/environments"), async (original) => {
  const connected = (id: string) => ({
    environmentId: id,
    label: id === "laptop" ? "Laptop" : id,
    connection: { phase: "connected" },
    serverConfig: {
      environment: {
        capabilities: { peerLinks: true, peerSettingsSecretCopy: state.routeOffered },
      },
      settings: { linkedEnvironmentsEnabled: true, textGenerators: { work: {} } },
    },
  });
  return {
    ...(await original()),
    useEnvironments: (() => ({
      environments: ["laptop", ...state.machines].map(connected),
    })) as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: state.toast, close: state.closeToast },
  };
});

function setup(options: { routeOffered?: boolean; permitted?: boolean; machines?: string[] } = {}) {
  state.run.mockReset().mockImplementation(async (_registry, _command, request) => ({
    _tag: "Success",
    value: state.answers.get(request.input.targetEnvironmentId) ?? { outcome: "copied" },
  }));
  state.toast.mockReset().mockReturnValue("toast-1");
  state.closeToast.mockReset();
  state.permitted = Atom.make(options.permitted ?? true);
  state.routeOffered = options.routeOffered ?? true;
  state.machines = options.machines ?? ["desktop", "server"];
  state.answers.clear();
}

const key: SecretCopyItem = {
  slot: secretCopySlot({ kind: "textGenerator", textGeneratorId: "work", field: "apiKey" })!,
  label: "Work generator",
};

function KeyRow() {
  const candidates = useSecretCopyCandidates(source);
  return (
    <>
      <SecretCopyDialogHost />
      {candidates === undefined ? (
        <p>Nothing to send</p>
      ) : (
        <UseOnAllMachinesButton
          label="Work generator"
          hazard
          onClick={() =>
            void copySavedSecrets({
              sourceEnvironmentId: source,
              items: [key],
              targets: candidates,
            })
          }
        />
      )}
    </>
  );
}

const sentTo = () => state.run.mock.calls.map(([, , request]) => request.input);

describe("copying a saved key to other machines", () => {
  it("warns and sends nothing when the user cancels", async () => {
    setup();
    await using screen = await render(<KeyRow />);
    await userEvent.click(
      screen.getByRole("button", { name: "Copy the saved key for Work generator to all machines" }),
    );
    await expect
      .element(page.getByText("Anyone with full access to those machines can use the key."))
      .toBeVisible();
    await expect.element(page.getByRole("listitem").filter({ hasText: "desktop" })).toBeVisible();
    await expect.element(page.getByRole("listitem").filter({ hasText: "server" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(state.run).not.toHaveBeenCalled();
  });

  it("sends one request per machine for the right slot once confirmed", async () => {
    setup();
    await using screen = await render(<KeyRow />);
    await userEvent.click(
      screen.getByRole("button", { name: "Copy the saved key for Work generator to all machines" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Copy key" }));
    await vi.waitFor(() => expect(state.run).toHaveBeenCalledTimes(2));
    expect(sentTo()).toEqual([
      { targetEnvironmentId: "desktop", slot: key.slot },
      { targetEnvironmentId: "server", slot: key.slot },
    ]);
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Copied the saved key to desktop, server",
      }),
    );
  });

  it("offers Replace for a machine with its own key and overwrites only after a second confirmation", async () => {
    setup();
    state.answers.set("server", { outcome: "exists" });
    state.answers.set("desktop", { outcome: "refused", reason: "link_not_full_access" });
    await using screen = await render(<KeyRow />);
    await userEvent.click(
      screen.getByRole("button", { name: "Copy the saved key for Work generator to all machines" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Copy key" }));
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    const [toast] = state.toast.mock.calls[0]!;
    expect(toast).toMatchObject({
      title: "Not everything was copied",
      description: [
        "Could not copy Work generator to desktop: the link is not full access, so upgrade the link.",
        "server already has its own key for Work generator.",
      ].join("\n"),
    });
    expect(sentTo().every((request) => request.replace === undefined)).toBe(true);

    state.run.mockClear();
    toast.actionProps.onClick();
    await expect.element(page.getByText(/already\s+have\s+their\s+own\s+key/)).toBeVisible();
    expect(state.run).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Replace key" }));
    await vi.waitFor(() => expect(state.run).toHaveBeenCalledTimes(1));
    expect(sentTo()).toEqual([{ targetEnvironmentId: "server", slot: key.slot, replace: true }]);
  });

  it("offers nothing without the route, a scope, or another machine", async () => {
    for (const options of [{ routeOffered: false }, { permitted: false }, { machines: [] }]) {
      setup(options);
      await using screen = await render(<KeyRow />);
      await expect.element(screen.getByText("Nothing to send")).toBeVisible();
    }
  });
});
