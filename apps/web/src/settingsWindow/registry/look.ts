import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const LOOK_GROUP = {
  id: "look",
  name: msg("Look"),
  pages: [
    {
      id: "look-theme",
      name: msg("Theme"),
      sections: [
        {
          id: "theme-colors",
          name: msg("Colors"),
          settings: [
            {
              id: "color-scheme",
              name: msg("Light or dark"),
              help: msg("Follow the system, or always use one."),
              differs: "computer",
            },
            { id: "theme", name: msg("Theme"), help: msg("Colors for the whole app.") },
            {
              id: "diff-color-scheme",
              name: msg("Diff colors"),
              help: msg("Colors for added and removed lines."),
              differs: "computer",
            },
            {
              id: "setting-appearance-contrast",
              name: msg("Contrast"),
              help: msg("How much text and borders stand out."),
              differs: "computer",
            },
            {
              id: "setting-glass-opacity",
              name: msg("Glass opacity"),
              help: msg("Higher makes menus and dialogs more solid."),
              differs: "computer",
            },
          ],
        },
        {
          id: "theme-movement",
          name: msg("Movement"),
          settings: [
            {
              id: "panel-animations",
              name: msg("Panel animations"),
              help: msg("How fast panels open and close."),
              differs: "computer",
            },
          ],
        },
        {
          id: "theme-machines",
          name: msg("Machines"),
          settings: [
            {
              id: "environment-identification",
              name: msg("Mark each machine"),
              help: msg("Artwork on the send button."),
              differs: "computer",
            },
          ],
        },
      ],
    },
    {
      id: "look-text",
      name: msg("Text"),
      sections: [
        {
          id: "text-fonts",
          name: msg("Fonts"),
          settings: [
            {
              id: "interface-font",
              name: msg("Interface"),
              help: msg("Menus, lists and messages."),
              differs: "computer",
            },
            {
              id: "separate-fonts",
              name: msg("Separate fonts for code"),
              help: msg("Pick the prompt, code and terminal fonts one by one."),
              differs: "computer",
            },
            {
              id: "prompt-font",
              name: msg("Prompt"),
              help: msg("The box you type in."),
              differs: "computer",
              indent: true,
            },
            {
              id: "code-font",
              name: msg("Code"),
              help: msg("Code blocks and diffs."),
              differs: "computer",
              indent: true,
            },
            {
              id: "terminal-font",
              name: msg("Terminal"),
              help: msg("Terminal text."),
              differs: "computer",
              indent: true,
            },
          ],
        },
        {
          id: "text-display",
          name: msg("Display"),
          settings: [
            {
              id: "word-wrap",
              name: msg("Wrap long lines"),
              help: msg("In code blocks, diffs and file previews."),
              differs: "computer",
            },
            {
              id: "time-format",
              name: msg("Time format"),
              help: msg("System follows your computer's clock setting."),
              differs: "computer",
            },
            {
              id: "font-smoothing",
              name: msg("Font smoothing"),
              help: msg("Makes text look a little thinner."),
              differs: "computer",
              only: "mac",
            },
          ],
        },
      ],
    },
    {
      id: "look-session-list",
      name: msg("Session list"),
      sections: [
        {
          id: "session-list-projects",
          name: msg("Projects"),
          settings: [
            {
              id: "project-grouping",
              name: msg("Combine the same project"),
              help: msg("Shows matching repositories from different machines as one project."),
              differs: "computer",
            },
            {
              id: "project-order",
              name: msg("Project order"),
              help: msg("The order of projects in the list."),
              differs: "computer",
            },
            {
              id: "project-color",
              name: msg("Project color"),
              help: msg("Each project gets a color no other project has, until all 17 are used."),
              differs: "computer",
            },
          ],
        },
        {
          id: "session-list-sessions",
          name: msg("Sessions"),
          settings: [
            {
              id: "working-shelf",
              name: msg("Working section"),
              help: msg("Folds running sessions into their own section."),
              differs: "computer",
            },
          ],
        },
        {
          id: "session-list-buttons",
          name: msg("Buttons at the bottom"),
          settings: [
            {
              id: "navigation-entries",
              name: msg("Small buttons under the list"),
              help: msg("Pull requests, issues and usage. Settings is always there."),
            },
          ],
        },
      ],
    },
    {
      id: "look-chat",
      name: msg("Chat"),
      sections: [
        {
          id: "chat-columns-section",
          name: msg("Columns"),
          settings: [
            {
              id: "chat-columns",
              name: msg("Columns"),
              help: msg("How many columns a wide chat splits into."),
              differs: "computer",
            },
            {
              id: "chat-width",
              name: msg("Line width"),
              help: msg("Empty uses the standard width."),
              differs: "computer",
            },
            {
              id: "chat-columns-narrow",
              name: msg("When there isn't enough room"),
              help: msg(
                "For example when you make the window smaller. With several columns, a line is never shorter than 40 characters.",
              ),
              differs: "computer",
            },
            {
              id: "chat-columns-min-width",
              name: msg("Shortest line"),
              help: msg("A line shorter than this counts as not enough room."),
              differs: "computer",
              indent: true,
            },
            {
              id: "chat-columns-button",
              name: msg("The columns button changes"),
              help: msg("The button under the message box."),
              differs: "computer",
            },
          ],
        },
        {
          id: "chat-web-pages",
          name: msg("Web pages in chat"),
          settings: [
            {
              id: "html-preview-width",
              name: msg("Web page preview width"),
              help: msg("Lets previews grow wider than the messages."),
              differs: "computer",
            },
          ],
        },
        {
          id: "chat-messages",
          name: msg("Messages"),
          settings: [
            {
              id: "tool-call-visibility",
              name: msg("Agent activity"),
              help: msg(
                "Commands, edits and searches in the chat. Questions and errors always show.",
              ),
              differs: "computer",
            },
            {
              id: "open-threads-at-last-user-message",
              name: msg("Open at your last message"),
              help: msg("Shows your last message on top instead of jumping to the end."),
              differs: "computer",
            },
            {
              id: "math-rendering",
              name: msg("Show math"),
              help: msg("Displays formulas instead of their source text."),
              differs: "computer",
            },
          ],
        },
        {
          id: "chat-message-box",
          name: msg("Message box"),
          settings: [
            {
              id: "effort-display",
              name: msg("Effort"),
              help: msg("Shows the reasoning effort as a name or as bars."),
              differs: "computer",
            },
          ],
        },
        {
          id: "chat-screen-reader",
          name: msg("Screen reader"),
          settings: [
            {
              id: "screen-reader-announcements",
              name: msg("Read out"),
              help: msg("What a screen reader hears from the open session."),
              differs: "computer",
            },
            {
              id: "screen-reader-window-title",
              name: msg("Status in the window title"),
              help: msg("Puts the session's status first in the title."),
              differs: "computer",
            },
          ],
        },
      ],
    },
    {
      id: "look-files",
      name: msg("Files and diffs"),
      sections: [
        {
          id: "files-diffs",
          name: msg("Diffs"),
          settings: [
            {
              id: "diff-layout",
              name: msg("Layout"),
              help: msg("Changes stacked or side by side."),
              differs: "computer",
            },
            {
              id: "default-diff-file-state",
              name: msg("Files start"),
              help: msg("How files look when you open a diff."),
              differs: "computer",
            },
            {
              id: "hide-whitespace-changes",
              name: msg("Hide whitespace changes"),
              help: msg("Ignores edits that only change spaces."),
              differs: "computer",
            },
          ],
        },
        {
          id: "files-opening",
          name: msg("Opening"),
          settings: [
            {
              id: "pull-request-links-open-in-app",
              name: msg("Open pull requests here"),
              help: msg("Off opens them on the Git website."),
              differs: "computer",
            },
            {
              id: "proactive-panels",
              name: msg("Open panels automatically"),
              help: msg("Shows subagents, pull requests or changes when they matter."),
              differs: "computer",
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
