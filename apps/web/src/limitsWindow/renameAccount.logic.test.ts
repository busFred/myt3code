import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { keepsItsName, renameMutation } from "./renameAccount.logic";

const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex_work");
const machine = (providerInstanceRename: boolean, displayName?: string) =>
  ({
    environment: { capabilities: { providerInstanceRename } },
    settings: { providerInstances: { [instanceId]: { driver: codex, displayName } } },
  }) as unknown as Parameters<typeof keepsItsName>[0];

it("sends an account's name, and nothing to a server that would replace the account", () => {
  expect(renameMutation(machine(true), instanceId, codex, "New")).toEqual({
    operation: "rename",
    instanceId,
    driver: codex,
    displayName: "New",
  });
  expect(renameMutation(machine(true), instanceId, codex, "")).toMatchObject({ displayName: null });
  expect(renameMutation(machine(false, "Old"), instanceId, codex, "New")).toBeNull();
});

it("tells where an account keeps its name", () => {
  expect(keepsItsName(machine(false, "Old"), instanceId)).toBe(true);
  expect(keepsItsName(machine(false), instanceId)).toBe(false);
  expect(keepsItsName(machine(true, "Old"), instanceId)).toBe(false);
});
