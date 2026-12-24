import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const ABOUT_GROUP = {
  id: "about",
  name: msg("About"),
  pages: [
    {
      id: "about",
      name: msg("About"),
      sections: [
        {
          id: "about-app",
          name: msg("T3 Code"),
          settings: [
            {
              id: "welcome-page",
              name: msg("Welcome page"),
              help: msg("See agents, import projects, set up your phone."),
            },
            { id: "privacy-policy", name: msg("Privacy") },
            { id: "open-source-licenses", name: msg("Licenses") },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
