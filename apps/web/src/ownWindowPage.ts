import { isLimitsWindowPage } from "./limitsWindow/openLimits";
import { isSettingsWindowPage } from "./settingsWindow/openSettings";

/** Whether this page is the settings or limits window, which starts only what it needs. */
export const isOwnWindowPage = (): boolean => isSettingsWindowPage() || isLimitsWindowPage();
