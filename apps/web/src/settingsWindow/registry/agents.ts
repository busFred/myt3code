import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const AGENTS_GROUP = {
  id: "agents",
  name: msg("Agents"),
  pages: [
    {
      id: "agents-accounts",
      name: msg("Accounts and models"),
      sections: [
        {
          id: "accounts-agents",
          name: msg("Agents"),
          list: true,
          settings: [{ id: "providers", name: msg("Add an account or agent") }],
        },
        {
          id: "accounts-other-models",
          name: msg("Other models"),
          settings: [
            {
              id: "text-generators",
              name: msg("Text models"),
              help: msg("For titles and commit messages, without starting an agent."),
            },
            {
              id: "usage-providers",
              name: msg("Usage sources"),
              help: msg("Extra places to read your limits from."),
            },
          ],
        },
        {
          id: "accounts-status",
          name: msg("Status"),
          settings: [
            {
              id: "provider-health-check-interval",
              name: msg("Refresh status every"),
              help: msg("0 turns it off."),
              differs: "machine",
            },
          ],
        },
        {
          id: "account-sessions",
          name: msg("Long sessions"),
          onScreen: msg("An account"),
          settings: [
            {
              id: "compact-idle-threads",
              name: msg("Shorten when idle"),
              help: msg("For sessions over 200,000 tokens."),
              differs: "machine",
            },
          ],
        },
      ],
    },
    {
      id: "agents-skills",
      name: msg("Skills"),
      sections: [
        {
          id: "skills-files",
          name: "",
          list: true,
          settings: [
            {
              id: "skill-files",
              name: msg("Skills"),
              help: msg("Read and edit the files of your skills and plugins."),
            },
          ],
        },
        {
          id: "skills-create",
          name: "",
          screen: "create",
          settings: [{ id: "skill-create", name: msg("Create a skill") }],
        },
        {
          id: "skills-import",
          name: "",
          screen: "import",
          settings: [
            {
              id: "skill-import",
              name: msg("Import a skill folder"),
              help: msg("Copies a folder with a SKILL.md into your own skills."),
            },
          ],
        },
        {
          id: "skills-link",
          name: "",
          screen: "link",
          settings: [
            {
              id: "skill-link",
              name: msg("Link a skills repo"),
              help: msg("Shows your own copy of a skills or plugin repo, so you can edit it."),
            },
          ],
        },
      ],
    },
    {
      id: "agents-instructions",
      name: msg("Instructions"),
      sections: [
        {
          id: "instructions-files",
          name: "",
          list: true,
          settings: [
            {
              id: "instruction-files",
              name: msg("Instructions"),
              help: msg("What every session of an agent is told first."),
              keywords: ["CLAUDE.md", "AGENTS.md", "GEMINI.md"],
            },
          ],
        },
      ],
    },
    {
      id: "agents-tools",
      name: msg("Tools"),
      sections: [
        {
          id: "tools-servers",
          name: msg("MCP servers"),
          list: true,
          settings: [
            {
              id: "mcp-servers",
              name: msg("Add a server"),
              help: msg("MCP servers give agents more tools."),
            },
          ],
        },
        {
          id: "tools-sign-in",
          name: msg("Sign-in"),
          settings: [
            {
              id: "mcp-gateway-beta",
              name: msg("Sign in through T3 Code"),
              help: msg("Keeps sign-ins out of the agents' own files. Beta."),
              differs: "machine",
            },
          ],
        },
      ],
    },
    {
      id: "agents-browser",
      name: msg("Browser"),
      sections: [
        {
          id: "browser-agents",
          name: msg("Agents"),
          settings: [
            {
              id: "agent-browser-access",
              name: msg("Agents can use the browser"),
              help: msg("Applies when an agent next starts."),
              differs: "project",
            },
            {
              id: "browser-auto-show-floating-preview",
              name: msg("Show it when an agent opens it"),
              help: msg("A small floating preview."),
              differs: "computer",
            },
          ],
        },
        {
          id: "browser-browsing",
          name: msg("Browsing"),
          settings: [
            {
              id: "browser-link-target",
              name: msg("Open links in"),
              help: msg("Hold Ctrl to use your normal browser."),
              differs: "computer",
            },
            {
              id: "browser-search-engine",
              name: msg("Search with"),
              help: msg("For the address bar."),
              differs: "computer",
            },
            {
              id: "browser-profiles",
              name: msg("Profiles"),
              help: msg("Keep cookies and sign-ins apart."),
            },
          ],
        },
        {
          id: "browser-new-tabs",
          name: msg("New tabs"),
          settings: [
            // Profiles exist on one computer only.
            { id: "browser-default-profile", name: msg("Profile"), differs: "never" },
            { id: "browser-default-viewport", name: msg("Size"), differs: "computer" },
            { id: "browser-default-zoom", name: msg("Zoom"), differs: "computer" },
            { id: "browser-default-appearance", name: msg("Light or dark"), differs: "computer" },
          ],
        },
        {
          id: "browser-recordings",
          name: msg("Recordings"),
          settings: [
            {
              id: "browser-recording-frame-rate",
              name: msg("Smoothness"),
              help: msg("30 saves space, 60 looks smoother."),
              differs: "computer",
            },
            {
              id: "browser-recording-key-presses",
              name: msg("Show key presses"),
              differs: "computer",
            },
            {
              id: "browser-recording-mouse-presses",
              name: msg("Show mouse clicks"),
              differs: "computer",
            },
          ],
        },
      ],
    },
    {
      id: "agents-devices",
      name: msg("Devices"),
      sections: [
        {
          id: "devices-simulators",
          name: msg("Phones and simulators"),
          settings: [
            {
              id: "device-hub",
              name: msg("Use devices"),
              help: msg("Shows simulators in the Device panel."),
              differs: "machine",
            },
            {
              id: "agent-device-access",
              name: msg("Agents can use them"),
              help: msg("Applies to new agent sessions."),
              differs: "machine",
              indent: true,
            },
          ],
        },
        {
          id: "devices-sources",
          name: msg("Where they come from"),
          settings: [
            {
              id: "device-platform-support",
              name: msg("This machine"),
              help: msg("Simulators installed here."),
            },
            {
              id: "device-sources",
              name: msg("Other sources"),
              help: msg("Remote Macs and services."),
            },
            {
              id: "simlock-hosts",
              name: msg("Simlock hosts"),
              help: msg("Rent simulators from your own hosts. Early test."),
              differs: "machine",
            },
          ],
        },
      ],
    },
    {
      id: "agents-automations",
      name: msg("Automations"),
      sections: [
        {
          id: "automations-scheduled",
          name: msg("Scheduled"),
          list: true,
          settings: [
            {
              id: "scheduled-tasks",
              name: msg("New automation"),
              help: msg("Runs a session at a set time."),
            },
          ],
        },
        {
          id: "automations-workflows",
          name: msg("Workflows"),
          settings: [
            {
              id: "workflows-beta",
              name: msg("Workflows"),
              help: msg("Runs multi-step jobs from files. Beta."),
              differs: "machine",
            },
            {
              id: "workflow-skipped-runs",
              name: msg("Skipped runs to keep"),
              help: msg("Older skipped runs are deleted."),
              differs: "machine",
              indent: true,
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
