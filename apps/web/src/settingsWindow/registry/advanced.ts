import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const ADVANCED_GROUP = {
  id: "advanced",
  name: msg("Advanced"),
  pages: [
    {
      id: "advanced-experiments",
      name: msg("Experiments"),
      sections: [
        {
          id: "experiments-window",
          name: msg("Window"),
          settings: [
            {
              id: "layout-mode",
              name: msg("Layout"),
              help: msg("T3 Code's own layout has fewer features in this version."),
              differs: "computer",
            },
            {
              id: "side-thread-open-target",
              name: msg("Open subagents in"),
              help: msg("For subagents on other machines. Those here open as a tab."),
              differs: "computer",
            },
          ],
        },
        {
          id: "experiments-early",
          name: msg("Try early features"),
          settings: [
            {
              id: "thread-groups",
              name: msg("Session groups"),
              help: msg("Keep sessions with one goal together."),
              differs: "machine",
            },
            {
              id: "thread-group-tint",
              name: msg("Color the groups"),
              help: msg("Tints each group with its icon's color."),
              differs: "computer",
              indent: true,
            },
            {
              id: "broadcast-mode",
              name: msg("Streaming mode"),
              help: msg("Hides emails, addresses and keys on screen."),
              differs: "computer",
            },
            {
              id: "background-compaction-beta",
              name: msg("Prepare summaries early"),
              help: msg("Shorter pauses in long sessions. For Codex, Claude, Pi and OpenCode."),
              differs: "machine",
            },
          ],
        },
        {
          id: "experiments-feedback",
          name: msg("Feedback"),
          settings: [
            {
              id: "agent-feedback",
              name: msg("Agents can report problems"),
              help: msg("Sends feedback about T3 Code."),
              differs: "machine",
            },
          ],
        },
      ],
    },
    {
      id: "advanced-diagnostics",
      name: msg("Diagnostics"),
      sections: [
        {
          id: "diagnostics-inside",
          name: msg("Look inside"),
          settings: [
            {
              id: "diagnostics",
              name: msg("Processes and logs"),
              help: msg("What is running and how much it uses."),
            },
            {
              id: "telemetry-export",
              name: msg("Send data elsewhere"),
              help: msg("OpenTelemetry, for your own monitoring."),
            },
          ],
        },
        {
          id: "diagnostics-telemetry",
          name: msg("Usage data"),
          list: true,
          settings: [
            {
              id: "telemetry",
              name: msg("Telemetry"),
              help: msg("What T3 Code sends to its makers."),
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
