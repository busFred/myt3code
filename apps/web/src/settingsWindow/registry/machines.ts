import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const MACHINES_GROUP = {
  id: "machines",
  name: msg("Machines"),
  pages: [
    {
      id: "machines-list",
      name: msg("My machines"),
      sections: [
        {
          id: "machines-all",
          name: "",
          list: true,
          settings: [
            {
              id: "remote-environments",
              name: msg("Add a machine or phone"),
              replaces: [
                "mobile-app",
                "linked-environments",
                "link-paired-machines",
                "auto-add-linked-environments",
              ],
            },
          ],
        },
        {
          id: "machines-this-computer",
          name: msg("This computer"),
          settings: [
            {
              id: "local-environment",
              name: msg("Run agents here"),
              help: msg("Off uses only your other machines."),
              only: "desktop",
            },
            {
              id: "cli-command",
              name: msg("The t3 command"),
              help: msg("Use T3 Code in a terminal."),
            },
            {
              id: "wsl-backend",
              name: msg("Also run in WSL"),
              help: msg("Next to Windows."),
              differs: "never",
              only: "windows",
            },
          ],
        },
        {
          id: "machines-together",
          name: msg("Working together"),
          settings: [
            {
              id: "load-balancing",
              name: msg("Share the work"),
              help: msg("Sends new sessions to a machine that has room."),
            },
          ],
        },
        {
          id: "machines-other-people",
          name: msg("Other people"),
          settings: [
            {
              id: "guest-links",
              name: msg("Links to one session"),
              help: msg("They see only that session, not your machines. Beta."),
              differs: "never",
            },
          ],
        },
        {
          id: "machine-details",
          name: "",
          onScreen: msg("A machine"),
          settings: [
            {
              id: "connections-environment",
              name: msg("Name"),
              help: msg("What this machine is called in T3 Code."),
            },
            { id: "environment-icon", name: msg("Icon") },
          ],
        },
      ],
    },
    {
      id: "machines-network",
      name: msg("Network"),
      sections: [
        {
          id: "network-reach",
          name: msg("Reach it from"),
          settings: [
            {
              id: "network-access",
              name: msg("Your network"),
              help: msg("Other devices nearby can connect."),
              differs: "never",
              only: "desktop",
            },
            {
              id: "tailscale-https",
              name: msg("Tailscale"),
              help: msg("A secure address on your Tailscale network."),
              differs: "never",
              only: "desktop",
            },
            {
              id: "t3-connect",
              name: msg("Anywhere, with T3 Connect"),
              help: msg("Needs a sign-in."),
              keywords: [msg("account sign out profile phones T3 Chat approve a waiting machine")],
            },
          ],
        },
        {
          id: "network-joining",
          name: msg("Joining"),
          settings: [
            {
              id: "connect-device-approval",
              name: msg("Ask before something new joins"),
              help: msg("For T3 Connect sign-ins. Codes are not asked about."),
              differs: "never",
            },
          ],
        },
        {
          id: "network-others",
          name: msg("What others can use"),
          settings: [
            {
              id: "preview-tunnel",
              name: msg("Local web pages"),
              help: msg("Lets your devices open pages running here."),
              differs: "never",
            },
            {
              id: "mcp-url",
              name: msg("Address for outside agents"),
              help: msg("For example ChatGPT."),
            },
            {
              id: "publish-agent-activity",
              name: msg("Phone activity"),
              help: msg("Sends progress to your phone."),
              differs: "never",
            },
            {
              id: "hold-webhooks-while-offline",
              name: msg("Hold webhooks while offline"),
              help: msg("Keeps them for up to 24 hours."),
              differs: "never",
            },
          ],
        },
      ],
    },
    {
      id: "machines-secrets",
      name: msg("Secrets"),
      sections: [
        {
          id: "secrets-managers",
          name: msg("Password managers"),
          list: true,
          settings: [
            {
              id: "secret-providers",
              name: msg("Password managers"),
              help: msg("Use saved secrets in agent settings."),
            },
            { id: "secret-providers-add", name: msg("Add another") },
          ],
        },
      ],
    },
    {
      id: "machines-storage",
      name: msg("Storage and upkeep"),
      sections: [
        {
          id: "storage-power",
          name: msg("Power"),
          settings: [
            {
              id: "keep-awake-while-agents-work",
              name: msg("Stay awake while agents work"),
              help: msg("Closing a laptop still makes it sleep."),
              differs: "machine",
            },
            {
              id: "background-activity",
              name: msg("Background work"),
              help: msg("How much runs when you're away."),
              differs: "machine",
            },
          ],
        },
        {
          id: "storage-space",
          name: msg("Space"),
          settings: [
            {
              id: "storage-artifacts",
              name: msg("Delete old captures and logs"),
              help: msg("Old capture links stop working."),
              differs: "machine",
            },
            {
              id: "delete-old-tool-calls",
              name: msg("Delete old tool calls"),
              help: msg("Once a machine's history passes 1 GB. Messages and answers stay."),
              differs: "machine",
            },
            {
              id: "storage-delete-now",
              name: msg("Clean up now"),
              help: msg("Uses the rules above."),
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
