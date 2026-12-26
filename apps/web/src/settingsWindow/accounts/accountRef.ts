import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

/** What a screen of the accounts page is about, as the text in its link. */
export function screenItem(environmentId: EnvironmentId, ...parts: ReadonlyArray<string>): string {
  return [environmentId, ...parts].map(encodeURIComponent).join("|");
}

/** The machine a screen is about, and the rest: an account, an agent or a model. */
export function parseScreenItem(item: string | undefined): {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
} {
  const [environmentId = "", ...parts] = (item ?? "").split("|").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  return { environmentId: environmentId as EnvironmentId, parts };
}

export const accountScreen = (environmentId: EnvironmentId, instanceId: ProviderInstanceId) => ({
  name: "account",
  item: screenItem(environmentId, instanceId),
});
