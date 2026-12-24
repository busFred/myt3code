import { createFileRoute, redirect } from "@tanstack/react-router";

import { settingsWindowLink } from "../settingsWindow/link";

export const Route = createFileRoute("/settings-window/")({
  beforeLoad: () => {
    throw redirect({ ...settingsWindowLink({ page: "look-theme" }), replace: true });
  },
});
