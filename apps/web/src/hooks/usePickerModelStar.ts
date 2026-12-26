import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { useToggleEnvironmentModelFavorite } from "./useSettings";

// Loaded on the first star: it reads parts of the settings window.
const loadPickerStar = () => import("../settingsWindow/accounts/pickerStar");

/** The star in a chat's model picker, which counts for all of the user's machines. */
export function usePickerModelStar(environmentId: EnvironmentId | null) {
  const toggleOnlyHere = useToggleEnvironmentModelFavorite(environmentId);
  return async (provider: ProviderInstanceId, model: string) => {
    if (environmentId === null) return;
    const { toggleStarFromPicker } = await loadPickerStar();
    const saved = toggleStarFromPicker(environmentId, provider, model);
    if (!saved) await toggleOnlyHere(provider, model);
  };
}
