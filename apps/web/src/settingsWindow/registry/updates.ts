import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const UPDATES_GROUP = {
  id: "updates",
  name: msg("Updates"),
  pages: [
    {
      id: "updates",
      name: msg("Updates"),
      sections: [
        {
          id: "updates-app",
          name: msg("T3 Code"),
          settings: [
            { id: "app-version", name: msg("Version") },
            {
              id: "update-choices",
              name: msg("Choose what to update"),
              help: msg("Servers, agents and machines."),
            },
            {
              id: "reinstall",
              name: msg("Reinstall"),
              help: msg("Fixes a mismatch between app and service."),
              differs: "never",
              only: "desktop",
            },
          ],
        },
        {
          id: "updates-agents",
          name: msg("Agents"),
          settings: [
            {
              id: "provider-update-checks",
              name: msg("Look for agent updates"),
              help: msg("Off also stops new models from showing up."),
              differs: "machine",
            },
            {
              id: "provider-auto-update",
              name: msg("Install them automatically"),
              help: msg("Only while no agent is working."),
              differs: "machine",
              indent: true,
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
