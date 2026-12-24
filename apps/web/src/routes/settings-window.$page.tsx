import { createFileRoute, redirect } from "@tanstack/react-router";

import { validateSettingsWindowSearch } from "../settingsWindow/link";
import { SettingsWindow } from "../settingsWindow/SettingsWindow";

export const Route = createFileRoute("/settings-window/$page")({
  validateSearch: validateSettingsWindowSearch,
  beforeLoad: ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: SettingsWindow,
});
